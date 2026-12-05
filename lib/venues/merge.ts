/**
 * Merging one venue into another: everything the source holds moves into the target, then the source
 * goes. Rooms keep their ids (floor plans made from them still find their template). Details the target
 * already has win; ones it lacks are filled from the source; notes and custom fields are combined.
 */
import type { Venue, VenueField, VenueRoom } from "@/types";

/** Where the source venue's own sign pack goes: the target venue, one of the rooms, or nowhere. */
export type SourcePackDestination = "venue" | "discard" | { roomId: string; /** Which venue the room is in now. */ from?: "source" | "target" };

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

/**
 * `packTo` may be left out only when it can't lose anything: the source has no sign pack, or the
 * target has none for it to replace.
 */
export function mergeVenues(target: Venue, source: Venue, packTo?: SourcePackDestination): Venue {
  if (target.id === source.id) throw new Error("A venue can't be merged into itself.");
  const names = new Set(target.rooms.map((r) => key(r.name)));
  const ids = new Set(target.rooms.map((r) => r.id));
  // A source room whose id the target already uses gets a new one; remember it for `packTo`.
  const renamedIds = new Map<string, string>();
  const incoming: VenueRoom[] = source.rooms.map((room) => {
    const id = ids.has(room.id) ? crypto.randomUUID() : room.id;
    if (id !== room.id) renamedIds.set(room.id, id);
    return {
      ...room,
      // Two rooms with the same name stay apart, named so you can tell them apart.
      name: names.has(key(room.name)) ? `${room.name} (${source.name})` : room.name,
      id
    };
  });
  let rooms = [...target.rooms, ...incoming];
  let signage = target.signage;

  if (source.signage) {
    if (!packTo && target.signage) {
      throw new Error(`Choose where ${source.name}'s sign pack goes: ${target.name} already has one.`);
    }
    const to = packTo ?? "venue";
    if (to === "venue") signage = source.signage;
    else if (to !== "discard") {
      // A source room may have been given a new id above; a target room keeps its own.
      const roomId = to.from === "source" ? (renamedIds.get(to.roomId) ?? to.roomId) : to.roomId;
      const room = rooms.find((r) => r.id === roomId);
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

/** Where a venue merged in as a room lands: a new room, or one the target venue already has. */
export type RoomMergeDestination = "new" | { roomId: string };

/** A pack moving from a venue into a room: a venue line that just named the old venue now names the new one. */
function packAsRoomPack(pack: NonNullable<Venue["signage"]>, sourceName: string): NonNullable<Venue["signage"]> {
  return pack.venueLabel && key(pack.venueLabel) === key(sourceName) ? { ...pack, venueLabel: undefined } : pack;
}

/** A name not already used by any of the rooms, adding " (2)", " (3)"… when it is. */
function freeName(name: string, taken: Set<string>): string {
  let candidate = name;
  for (let n = 2; taken.has(key(candidate)); n += 1) candidate = `${name} (${n})`;
  taken.add(key(candidate));
  return candidate;
}

/**
 * Merging a venue into another as one of its rooms ("The Drawing Room" set up as a venue of its own,
 * which is really a room of Clifton Hill House). The source's notes and custom fields go onto the room,
 * with its address, phone and email as custom fields; its venue sign pack becomes the room's pack
 * (unless the existing room's own pack is kept). If the source had a single room, that room is folded in
 * too when nothing clashes (floor plan, sign pack); otherwise its rooms join the venue as rooms of their
 * own, named "<source> – <room>". The source's logo isn't kept: rooms print their venue's logo.
 */
export function mergeVenueAsRoom(
  target: Venue,
  source: Venue,
  into: RoomMergeDestination,
  keepRoomPack = false
): Venue {
  if (target.id === source.id) throw new Error("A venue can't be merged into itself.");
  const existing = into === "new" ? null : target.rooms.find((r) => r.id === into.roomId);
  if (into !== "new" && !existing) throw new Error(`The room chosen isn't in ${target.name}.`);
  const taken = new Set(target.rooms.filter((r) => r.id !== existing?.id).map((r) => key(r.name)));
  const ids = new Set(target.rooms.map((r) => r.id));

  const contact: VenueField[] = (
    [
      ["Address", source.address],
      ["Phone", source.phone],
      ["Email", source.email]
    ] as const
  )
    .filter(([, value]) => value?.trim())
    .map(([label, value]) => ({ id: crypto.randomUUID(), label, value: value!.trim() }));

  let room: VenueRoom = existing ?? { id: crypto.randomUUID(), name: freeName(source.name, taken), fields: [] };
  room = {
    ...room,
    notes: combineText(room.notes, source.notes),
    fields: combineFields(room.fields, [...contact, ...source.fields])
  };
  if (source.signage && !(room.signage && keepRoomPack)) room = { ...room, signage: packAsRoomPack(source.signage, source.name) };

  let rest = source.rooms;
  const only = source.rooms.length === 1 ? source.rooms[0] : null;
  if (only && !(room.floorplan && only.floorplan) && !(room.signage && only.signage)) {
    room = {
      ...room,
      // A new room takes the folded room's id, so plans made from its floor plan still find it.
      ...(!existing && !ids.has(only.id) ? { id: only.id } : {}),
      notes: combineText(room.notes, only.notes),
      fields: combineFields(room.fields, only.fields),
      ...(only.floorplan ? { floorplan: only.floorplan } : {}),
      ...(only.signage ? { signage: only.signage } : {})
    };
    rest = [];
  }
  ids.add(room.id);
  taken.add(key(room.name));

  const separate: VenueRoom[] = rest.map((r) => ({
    ...r,
    name: freeName(key(r.name).includes(key(source.name)) ? r.name : `${source.name} – ${r.name}`, taken),
    ...(ids.has(r.id) ? { id: crypto.randomUUID() } : {})
  }));

  return {
    ...target,
    rooms: [...(existing ? target.rooms.map((r) => (r.id === existing.id ? room : r)) : [...target.rooms, room]), ...separate]
  };
}

/** Point doors that lead to one room at another instead (after a merge took the first room's id away). */
export function relinkDoors(rooms: VenueRoom[], from: string, to: string): VenueRoom[] {
  return rooms.map((r) => {
    const fp = r.floorplan;
    if (!fp?.room.openings?.some((o) => o.leadsTo === from)) return r;
    const openings = fp.room.openings.map((o) => (o.leadsTo === from ? { ...o, leadsTo: to } : o));
    return { ...r, floorplan: { ...fp, room: { ...fp.room, openings } } };
  });
}

/**
 * Fold one room into another of the same venue: a room with a sign pack and the same room brought in
 * from MazeMap with a floor plan, say. The merged room keeps `into`'s name and takes whichever floor plan
 * and sign pack either has; notes and custom fields are combined. It keeps the id of the room whose
 * floor plan it takes, so plans made from that floor plan still find it.
 */
export function mergeRooms(venue: Venue, fromId: string, intoId: string): { venue: Venue; roomId: string } {
  if (fromId === intoId) throw new Error("A room can't be merged into itself.");
  const from = venue.rooms.find((r) => r.id === fromId);
  const into = venue.rooms.find((r) => r.id === intoId);
  if (!from || !into) throw new Error("One of the rooms isn't in this venue any more. Reload the page.");
  if (from.floorplan && into.floorplan) {
    throw new Error(`${from.name} and ${into.name} both have a floor plan. To join two floor plans into one, pick both on the venue map and use Combine.`);
  }
  if (from.signage && into.signage) {
    throw new Error(`${from.name} and ${into.name} both have a sign pack. Move or remove one of them first.`);
  }
  const id = from.floorplan ? from.id : into.id;
  const floorplan = into.floorplan ?? from.floorplan;
  const signage = into.signage ?? from.signage;
  const merged: VenueRoom = {
    id,
    name: into.name,
    notes: combineText(into.notes, from.notes),
    fields: combineFields(into.fields, from.fields),
    ...(floorplan ? { floorplan } : {}),
    ...(signage ? { signage } : {})
  };
  const dropped = id === from.id ? into.id : from.id;
  const rooms = venue.rooms.filter((r) => r.id !== from.id).map((r) => (r.id === into.id ? merged : r));
  return { venue: { ...venue, rooms: relinkDoors(rooms, dropped, id) }, roomId: id };
}
