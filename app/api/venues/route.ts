import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { venueCreateSchema } from "@/lib/validation/venueSchemas";
import { createVenue, listVenues } from "@/lib/venues/store";

export async function GET() {
  try {
    return NextResponse.json({ venues: await listVenues() });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to list venues.") }, { status: 500 });
  }
}

/** Add a venue with just a name (and optionally a logo). Everything else is filled in on the Venues page. */
export const POST = logged(async (request: Request) => {
  const parsed = venueCreateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid venue — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  try {
    return NextResponse.json({ venue: await createVenue(parsed.data) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to add the venue.") }, { status: 500 });
  }
});
