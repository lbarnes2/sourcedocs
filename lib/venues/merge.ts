/**
 * Merging one venue into another: everything the source holds moves into the target, then the source
 * goes. Rooms keep their ids (floor plans made from them still find their template). Details the target
 * already has win; ones it lacks are filled from the source; notes and custom fields are combined.
 */
import type { Venue, VenueField, VenueRoom } from "@/types";

/** Where the source venue's own sign pack goes: the target venue, one of the rooms, or nowhere. */
export type SourcePackDestination = "venue" | "discard" | { roomId: string };

const key = (s: string) => s.trim().toLowerCase();

function combineFields(a: VenueField[], b: VenueField[]): VenueField[] {
  const have = new Set(a.map((f) => `${key(f.label)}\u0000${key(f.value)}`));
  const ids = new Set(a.map((f) => f.id));
  return [
    ...a,
    ...b
      .filter((f) => !have.has(`${key(f.label)}\u0000${key(f.value)}`))
      .map((f) => (ids.has(f.id) ? { ...f, id: crypto.randomUUID() } : f))
  ];
}

function combineText(a: string | undefined, b: string | undefined): string | undefined {
  if (!a?.trim()) return b;
  if (!b?.trim() || key(a) === key(b)) return a;
  return `${a}\n\n${b}`;
}

export function mergeVenues(target: Venue, source: Venue, packTo: SourcePackDestination): Venue {
  if (target.id === source.id) throw new Error("A venue can't be merged into itself.");
  const names = new Set(target.rooms.map((r) => key(r.name)));
  const ids = new Set(target.rooms.map((r) => r.id));
  const incoming: VenueRoom[] = source.rooms.map((room) => ({
    ...room,
    // Two rooms with the same name stay apart, named so you can tell them apart.
    name: names.has(key(room.name)) ? `${room.name} (${source.name})` : room.name,
    ...(ids.has(room.id) ? { id: crypto.randomUUID() } : {})
  }));
  let rooms = [...target.rooms, ...incoming];
  let signage = target.signage;

  if (source.signage) {
    if (packTo === "venue") signage = source.signage;
    else if (packTo !== "discard") {
      const room = rooms.find((r) => r.id === packTo.roomId);
      if (!room) throw new Error("The room chosen for the sign pack isn't in either venue.");
      rooms = rooms.map((r) => (r.id === room.id ? { ...r, signage: source.signage } : r));
    }
  }

  return {
    ...target,
    logoKey: target.logoKey ?? source.logoKey ?? null,
    address: target.address ?? source.address,
    phone: target.phone ?? source.phone,
    email: target.email ?? source.email,
    notes: combineText(target.notes, source.notes),
    fields: combineFields(target.fields, source.fields),
    rooms,
    ...(signage ? { signage } : {})
  };
}
