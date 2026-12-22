import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { z } from "zod";
import { CombineError, combineRooms } from "@/lib/floorplans/combineRooms";
import { errorMessage } from "@/lib/http/errorMessage";
import { deleteUnusedTraceImages } from "@/lib/floorplans/traceImages";
import { updateVenue } from "@/lib/venues/store";

type Ctx = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  roomIds: z.array(z.string().min(1).max(100)).min(2, "Pick at least two rooms to combine.").max(50),
  keepId: z.string().min(1).max(100),
  name: z.string().trim().min(1, "Give the combined room a name.").max(200)
});

/** Combine adjoining rooms on the venue map into one room with one outline. Returns the venue and the room's id. */
export const POST = logged(async (request: Request, context: Ctx) => {
  const { id } = await context.params;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: errorMessage(parsed.error, "Pick the rooms to combine.") }, { status: 400 });
  const { roomIds, keepId, name } = parsed.data;
  try {
    let roomId = "";
    let droppedOpenings = 0;
    let droppedFrom: string[] = [];
    let traces: string[] = [];
    const venue = await updateVenue(id, (stored) => {
      traces = stored.rooms.filter((r) => roomIds.includes(r.id)).flatMap((r) => (r.floorplan?.trace ? [r.floorplan.trace.key] : []));
      const result = combineRooms(stored, roomIds, keepId, name);
      roomId = result.roomId;
      droppedOpenings = result.droppedOpenings;
      droppedFrom = result.droppedFrom;
      return result.venue;
    });
    // The rooms combined away took their images to trace over with them (the kept room's stays).
    await deleteUnusedTraceImages(traces, venue);
    return NextResponse.json({ venue, roomId, droppedOpenings, droppedFrom });
  } catch (error) {
    const message = error instanceof CombineError ? error.message : errorMessage(error, "Couldn't combine the rooms.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
});
