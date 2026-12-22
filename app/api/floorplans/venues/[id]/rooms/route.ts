import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { deleteUnusedTraceImages } from "@/lib/floorplans/traceImages";
import { floorplanVenueOf, withRoomTemplate } from "@/lib/floorplans/venueRooms";
import { floorplanRoomTemplateSchema } from "@/lib/validation/floorplanSchemas";
import { updateVenue } from "@/lib/venues/store";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Save one room's floor plan template, adding the room to the venue if it's new. Returns the venue as
 * the plan editor sees it, with the room's new version.
 */
export const PUT = logged(async (request: Request, context: Ctx) => {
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
    // An image to trace over that was taken away or replaced isn't needed any more, unless another room
    // (a duplicate of this one) is traced over it too.
    if (previous) await deleteUnusedTraceImages([previous], venue);
    return NextResponse.json({ venue: floorplanVenueOf(venue) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to save the room.") }, { status: 400 });
  }
});
