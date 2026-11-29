import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/http/errorMessage";
import { signageProfileOf } from "@/lib/signage/venuePack";
import { listVenues } from "@/lib/venues/store";
import type { VenueSignageProfile } from "@/types";

/** Venues that have a sign pack, as profiles the sign pack generator prints from. */
export async function GET() {
  try {
    const profiles = (await listVenues()).map(signageProfileOf).filter((p): p is VenueSignageProfile => p != null);
    return NextResponse.json({ profiles });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to list venue sign packs.") }, { status: 500 });
  }
}
