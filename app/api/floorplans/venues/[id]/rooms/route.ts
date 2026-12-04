import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/http/errorMessage";
import { deleteTraceImage } from "@/lib/floorplans/traceImages";
import { floorplanVenueOf, withRoomTemplate } from "@/lib/floorplans/venueRooms";
import { floorplanRoomTemplateSchema } from "@/lib/validation/floorplanSchemas";
import { updateVenue } from "@/lib/venues/store";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Save one room's floor plan template, adding the room to the venue if it's new. Returns the venue as
 * the plan editor sees it, with the room's new version.
 */
export async function PUT(request: Request, context: Ctx) {
  const { id } = await context.params;
  const parsed = floorplanRoomTemplateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid room — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  try {
    const { mapShift, trace, ...template } = parsed.data;
    let previous: string | undefined;
    const venue = await updateVenue(id, (stored) => {
      previous = stored.rooms.find((r) => r.id === template.id)?.floorplan?.trace?.key;
      return withRoomTemplate(stored, template, mapShift, trace);
    });
    // An image to trace over that was taken away or replaced isn't needed any more.
    const now = venue.rooms.find((r) => r.id === template.id)?.floorplan?.trace?.key;
    if (previous && previous !== now) await deleteTraceImage(previous).catch(() => undefined);
    return NextResponse.json({ venue: floorplanVenueOf(venue) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to save the room.") }, { status: 400 });
  }
}
