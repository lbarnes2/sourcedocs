import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/http/errorMessage";
import { z } from "zod";
import { floorplanDocumentSchema } from "@/lib/validation/floorplanSchemas";
import { renderFloorplanDocumentPdf } from "@/lib/pdf/floorplanDocumentRender";
import { buildTableGuests, type TableGuestMap } from "@/lib/floorplans/guests";
import { isValidProjectUuid } from "@/lib/projects/projectKeys";
import { getProject } from "@/lib/projects/store";
import { getVenue } from "@/lib/venues/store";
import type { RoomNames } from "@/lib/floorplans/spaces";
import type { FloorplanDocument } from "@/types";

const bodySchema = z.object({
  floorplan: floorplanDocumentSchema
});

/** Guest counts are optional extras: a missing or unreadable project just prints without them. */
async function loadTableGuests(projectId: string | null | undefined): Promise<TableGuestMap | null> {
  if (!projectId || !isValidProjectUuid(projectId)) return null;
  try {
    const project = await getProject(projectId);
    return project ? buildTableGuests(project.guests) : null;
  } catch {
    return null;
  }
}

/** Names of the rooms in the venues the plan's rooms came from, for labels like "To Atrium". */
async function loadRoomNames(doc: FloorplanDocument): Promise<RoomNames | null> {
  const venueIds = new Set<string>();
  for (const o of doc.objects) {
    if (o.type === "room" && o.source && o.openings?.some((g) => g.leadsTo && g.leadsTo !== "outside")) venueIds.add(o.source.venueId);
  }
  if (!venueIds.size) return null;
  const names: RoomNames = {};
  await Promise.all(
    [...venueIds].map(async (id) => {
      try {
        const venue = await getVenue(id);
        for (const room of venue?.rooms ?? []) names[room.id] = room.name;
      } catch {
        /* labels just leave the room name out */
      }
    })
  );
  return names;
}

export async function POST(request: Request) {
  try {
    const raw = await request.json();
    const parsed = bodySchema.parse(raw);
    const tableGuests = await loadTableGuests(parsed.floorplan.projectId);
    const roomNames = await loadRoomNames(parsed.floorplan as FloorplanDocument);
    const pdfBytes = await renderFloorplanDocumentPdf(parsed.floorplan, { tableGuests, roomNames });
    return new NextResponse(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="floorplan.pdf"'
      }
    });
  } catch (error) {
    const message = errorMessage(error, "Failed to generate floorplan PDF.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
