import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { venueDetailsUpdateSchema } from "@/lib/validation/venueSchemas";
import { deleteUnusedTraceImages } from "@/lib/floorplans/traceImages";
import { deleteUnusedVenuePhotos, venuePhotoKeys } from "@/lib/venues/photos";
import { mergeVenueEdits } from "@/lib/venues/mergeEdits";
import { withRoomName } from "@/lib/venues/roomName";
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
 * others. With `base`, only what the page changed is saved. A new room with `copyOf` starts with a copy of that room's tool sections.
 */
export const PATCH = logged(async (request: Request, context: Ctx) => {
  const { id } = await context.params;
  const parsed = venueDetailsUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid venue — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  const { removedRoomIds, base, ...sent } = parsed.data;
  const { rooms } = sent;
  if (new Set(rooms.map((r) => r.id)).size !== rooms.length) {
    return NextResponse.json({ error: "Two rooms share an id." }, { status: 400 });
  }
  try {
    const removed = new Set(removedRoomIds);
    const listed = new Set(rooms.map((r) => r.id));
    let removedTraces: string[] = [];
    let photosBefore: string[] = [];
    const venue = await updateVenue(id, (stored) => {
      // A room the page knew about that's gone (combined or merged since the page loaded) mustn't come back empty.
      const gone = rooms.filter((r) => !r.added && !r.copyOf && !stored.rooms.some((s) => s.id === r.id));
      if (gone.length) {
        throw new Error(
          `${gone.map((r) => r.name).join(", ")} ${gone.length === 1 ? "isn't" : "aren't"} in this venue any more (combined or merged on another page). Reload the page to see the venue as it is now; your changes here weren't saved.`
        );
      }
      photosBefore = venuePhotoKeys(stored);
      const { rooms: roomEdits, ...details } = base ? mergeVenueEdits(stored, base, sent) : sent;
      removedTraces = stored.rooms.filter((r) => removed.has(r.id)).flatMap((r) => (r.floorplan?.trace ? [r.floorplan.trace.key] : []));
      return {
        ...stored,
        ...details,
        logoKey: details.logoKey ?? null,
        rooms: [
          ...roomEdits.map(({ copyOf, added: _added, ...room }): VenueRoom => {
            const own = stored.rooms.find((r) => r.id === room.id);
            // A renamed room's floor plan and sign pack follow its new name.
            if (own) return { ...(own.name === room.name ? own : withRoomName(own, room.name)), ...room };
            const copy = copyOf ? stored.rooms.find((r) => r.id === copyOf) : undefined;
            if (!copy) return room;
            // A copy is a room of its own: it starts off the venue map (on the same spot it would sit on top
            // of the original), isn't the MazeMap room the original came from, and wasn't combined from anything.
            const { formerIds: _formerIds, ...rest } = copy;
            const floorplan = copy.floorplan
              ? { ...copy.floorplan, mapPosition: undefined, mazemapPoiId: undefined, mazemapAlsoPoiIds: undefined }
              : undefined;
            return withRoomName({ ...rest, ...(floorplan ? { floorplan } : {}), ...room }, room.name);
          }),
          ...stored.rooms.filter((r) => !listed.has(r.id) && !removed.has(r.id))
        ]
      };
    });
    await deleteUnusedTraceImages(removedTraces, venue);
    await deleteUnusedVenuePhotos(photosBefore, venue);
    return NextResponse.json({ venue });
  } catch (error) {
    const message = errorMessage(error, "Failed to save the venue.");
    return NextResponse.json({ error: message }, { status: message === "Venue not found." ? 404 : 400 });
  }
});

export const DELETE = logged(async (_request: Request, context: Ctx) => {
  try {
    const { id } = await context.params;
    const before = await getVenue(id);
    await deleteVenue(id);
    // Images its rooms were traced over aren't needed any more.
    await deleteUnusedTraceImages(before?.rooms.flatMap((r) => (r.floorplan?.trace ? [r.floorplan.trace.key] : [])) ?? [], null);
    await deleteUnusedVenuePhotos(venuePhotoKeys(before), null);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to delete the venue.") }, { status: 400 });
  }
});
