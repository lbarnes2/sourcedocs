import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/http/errorMessage";
import { signageProfilesOf } from "@/lib/signage/venuePack";
import { listVenues } from "@/lib/venues/store";

/** Every sign pack, venues' and rooms', as profiles the sign pack generator prints from. */
export async function GET() {
  try {
    const profiles = (await listVenues()).flatMap(signageProfilesOf);
    return NextResponse.json({ profiles });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to list venue sign packs.") }, { status: 500 });
  }
}
