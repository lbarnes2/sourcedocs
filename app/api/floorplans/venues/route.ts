import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/http/errorMessage";
import { floorplanVenueOf } from "@/lib/floorplans/venueRooms";
import { listVenues } from "@/lib/venues/store";

/** Every venue, with the rooms that have a floor plan template. */
export async function GET() {
  try {
    return NextResponse.json({ venues: (await listVenues()).map(floorplanVenueOf) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to list venues.") }, { status: 500 });
  }
}
