import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { venueSignagePackSchema } from "@/lib/validation/venueSchemas";
import { updateVenue } from "@/lib/venues/store";
import type { Venue, VenueSignagePack } from "@/types";

type Ctx = { params: Promise<{ id: string }> };

/** Set (or with `null`, remove) the venue's own pack, or a room's pack when `roomId` is given. */
function withPack(venue: Venue, roomId: string | null, pack: VenueSignagePack | null): Venue {
  if (!roomId) {
    const { signage: _old, ...rest } = venue;
    return pack ? { ...rest, signage: pack } : rest;
  }
  if (!venue.rooms.some((r) => r.id === roomId)) throw new Error("That room isn't in this venue.");
  return {
    ...venue,
    rooms: venue.rooms.map((room) => {
      if (room.id !== roomId) return room;
      const { signage: _old, ...rest } = room;
      return pack ? { ...rest, signage: pack } : rest;
    })
  };
}

/** Set up or replace a sign pack: the venue's own, or a room's with `?room=<roomId>`. Returns the whole venue. */
export const PUT = logged(async (request: Request, context: Ctx) => {
  const { id } = await context.params;
  const roomId = new URL(request.url).searchParams.get("room");
  const parsed = venueSignagePackSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid sign pack — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  try {
    return NextResponse.json({ venue: await updateVenue(id, (venue) => withPack(venue, roomId, parsed.data)) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to save the sign pack.") }, { status: 400 });
  }
});

/** Remove a sign pack (the venue's own, or a room's with `?room=<roomId>`); the venue and rooms stay. */
export const DELETE = logged(async (request: Request, context: Ctx) => {
  const { id } = await context.params;
  const roomId = new URL(request.url).searchParams.get("room");
  try {
    return NextResponse.json({ venue: await updateVenue(id, (venue) => withPack(venue, roomId, null)) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to remove the sign pack.") }, { status: 400 });
  }
});
