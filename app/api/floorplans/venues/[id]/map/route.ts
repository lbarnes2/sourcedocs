import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { withVenueMap } from "@/lib/floorplans/venueRooms";
import { venueMapSchema } from "@/lib/validation/floorplanSchemas";
import { updateVenue } from "@/lib/venues/store";

type Ctx = { params: Promise<{ id: string }> };

/** Save the venue map: floors, wall thickness and where each room sits. Returns the whole venue. */
export const PUT = logged(async (request: Request, context: Ctx) => {
  const { id } = await context.params;
  const parsed = venueMapSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid map — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  try {
    const venue = await updateVenue(id, (stored) => withVenueMap(stored, parsed.data));
    return NextResponse.json({ venue });
  } catch (error) {
    const message = errorMessage(error, "Failed to save the map.");
    return NextResponse.json({ error: message }, { status: message === "Venue not found." ? 404 : 400 });
  }
});
