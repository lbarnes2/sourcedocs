import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { z } from "zod";
import { getAppSettings } from "@/lib/appSettings/store";
import { withMazemapRooms, type MazemapImportResult } from "@/lib/floorplans/mazemapRooms";
import { errorMessage } from "@/lib/http/errorMessage";
import { MazemapError } from "@/lib/mazemap/client";
import { buildingCopy } from "@/lib/mazemap/snapshot";
import { updateVenue } from "@/lib/venues/store";

type Ctx = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  campusId: z.number().int().positive(),
  buildingId: z.number().int(),
  poiIds: z.array(z.number().int().positive()).min(1, "Pick at least one room.").max(200)
});

/** Bring rooms in from the connected MazeMap: each becomes a room with a floor plan, placed on the venue map. */
export const POST = logged(async (request: Request, context: Ctx) => {
  const { id } = await context.params;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: errorMessage(parsed.error, "Pick some rooms.") }, { status: 400 });
  const { campusId, buildingId, poiIds } = parsed.data;
  const settings = await getAppSettings();
  const mazemap = settings.mazemap;
  if (!mazemap?.campuses.some((c) => c.id === campusId)) {
    return NextResponse.json({ error: "That campus isn't one of the connected MazeMap's." }, { status: 400 });
  }
  // From the saved copy of the campus: what the picker showed.
  let picked;
  let buildings;
  try {
    const wanted = new Set(poiIds);
    buildings = (await buildingCopy(campusId, mazemap.link, buildingId)).rooms;
    picked = buildings.filter((r) => wanted.has(r.poiId));
  } catch (error) {
    const message = error instanceof MazemapError ? error.message : "Couldn't load rooms from MazeMap.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
  if (!picked.length) return NextResponse.json({ error: "The saved copy of MazeMap doesn't have those rooms. Refresh it and pick again." }, { status: 400 });
  try {
    let result: Omit<MazemapImportResult, "venue"> = { added: [], skipped: 0, unusable: [] };
    await updateVenue(id, (venue) => {
      const { venue: next, ...rest } = withMazemapRooms(venue, picked, buildings);
      result = rest;
      return next;
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Couldn't add the rooms.") }, { status: 400 });
  }
});
