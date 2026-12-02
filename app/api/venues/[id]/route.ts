import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/http/errorMessage";
import { venueDetailsUpdateSchema } from "@/lib/validation/venueSchemas";
import { deleteVenue, getVenue, updateVenue } from "@/lib/venues/store";
import type { VenueRoom } from "@/types";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Ctx) {
  try {
    const { id } = await context.params;
    const venue = await getVenue(id);
    if (!venue) return NextResponse.json({ error: "Venue not found." }, { status: 404 });
    return NextResponse.json({ venue });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to load the venue.") }, { status: 400 });
  }
}

/**
 * Save a venue's details and its rooms' details (name, notes, custom fields, order). Each tool's own
 * section (sign pack, floor plans) is kept as stored. Only rooms named in `removedRoomIds` are removed:
 * a stored room the page didn't know about (added by another tool since it loaded) is kept, after the
 * others. A new room with `copyOf` starts with a copy of that room's tool sections.
 */
export async function PATCH(request: Request, context: Ctx) {
  const { id } = await context.params;
  const parsed = venueDetailsUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid venue — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  const { rooms, removedRoomIds, ...details } = parsed.data;
  if (new Set(rooms.map((r) => r.id)).size !== rooms.length) {
    return NextResponse.json({ error: "Two rooms share an id." }, { status: 400 });
  }
  try {
    const removed = new Set(removedRoomIds);
    const listed = new Set(rooms.map((r) => r.id));
    const venue = await updateVenue(id, (stored) => ({
      ...stored,
      ...details,
      logoKey: details.logoKey ?? null,
      rooms: [
        ...rooms.map(({ copyOf, ...room }): VenueRoom => {
          const own = stored.rooms.find((r) => r.id === room.id);
          if (own) return { ...own, ...room };
          const copy = copyOf ? stored.rooms.find((r) => r.id === copyOf) : undefined;
          // A copy starts off the venue map: on the same spot it would sit on top of the original.
          const floorplan = copy?.floorplan ? { ...copy.floorplan, mapPosition: undefined } : undefined;
          return { ...copy, ...(floorplan ? { floorplan } : {}), ...room };
        }),
        ...stored.rooms.filter((r) => !listed.has(r.id) && !removed.has(r.id))
      ]
    }));
    return NextResponse.json({ venue });
  } catch (error) {
    const message = errorMessage(error, "Failed to save the venue.");
    return NextResponse.json({ error: message }, { status: message === "Venue not found." ? 404 : 400 });
  }
}

export async function DELETE(_request: Request, context: Ctx) {
  try {
    const { id } = await context.params;
    await deleteVenue(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to delete the venue.") }, { status: 400 });
  }
}
