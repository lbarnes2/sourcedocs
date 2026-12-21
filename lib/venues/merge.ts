/**
 * Merging one venue into another: everything the source holds moves into the target, then the source
 * goes. Rooms keep their ids (floor plans made from them still find their template). Details the target
 * already has win; ones it lacks are filled from the source; notes and custom fields are combined.
 */
import { floorKey, withFloorInOrder } from "@/lib/floorplans/floorNames";
import { ROOM_TEMPLATE_UNITS_PER_METRE } from "@/lib/floorplans/roomTemplates";
import { packForRoom, withRoomName } from "@/lib/venues/roomName";
import type { Venue, VenueField, VenueFloor, VenuePhoto, VenueRoom } from "@/types";

/** Gap left between the target's rooms on its map and the rooms brought in from another venue's map (metres). */
const MAP_GAP_M = 3;

/** A room that took a new id (or name) on the way in: the old id stays findable, and its floor plan and pack follow the name. */
function arrived(room: VenueRoom, id: string, name: string): VenueRoom {
  const renamed = name === room.name ? room : withRoomName(room, name);
  return id === room.id ? renamed : { ...renamed, id, formerIds: [...new Set([...(room.formerIds ?? []), room.id])] };
}

/**
 * Bring the source venue's map along for the rooms that came from it (`brought`, by their ids in `merged`):
 * its floors join the target's (matched by storey, else added in order), and its rooms keep their places,
 * moved to the right of the target's rooms when the target has some on its map. The target's wall thickness
 * and MazeMap link-up win; without one, the source's is taken.
 */
function withSourceMap(target: Venue, source: Venue, merged: Venue, brought: Set<string>): Venue {
  const sourceFloors = source.floorplan?.floors ?? [];
  if (!sourceFloors.length) return merged;
  let floors: VenueFloor[] = [...(target.floorplan?.floors ?? [])];
  const floorFor = new Map<string, string>();
  const used = new Set(floors.map((f) => f.id));
  for (const f of sourceFloors) {
    const match = floors.find((t) => floorKey(t.name) === floorKey(f.name));
    if (match) {
      floorFor.set(f.id, match.id);
      continue;
    }
    const added = { id: used.has(f.id) ? crypto.randomUUID() : f.id, name: f.name };
    used.add(added.id);
    floors = target.floorplan?.floors.length ? withFloorInOrder(floors, added) : [...floors, added];
    floorFor.set(f.id, added.id);
  }
  // Where the target's rooms end on the right, and their top: the source's rooms go beside them.
  const width = (r: VenueRoom) => Math.max(0, ...r.floorplan!.room.points.map((p) => p.x)) / ROOM_TEMPLATE_UNITS_PER_METRE;
  const targetFloors = new Set((target.floorplan?.floors ?? []).map((f) => f.id));
  const theirs = target.rooms.filter((r) => r.floorplan?.mapPosition && targetFloors.has(r.floorplan.mapPosition.floorId));
  const ours = merged.rooms.filter((r) => brought.has(r.id) && r.floorplan?.mapPosition && floorFor.has(r.floorplan.mapPosition.floorId));
  let dx = 0;
  let dy = 0;
  if (theirs.length && ours.length) {
    const edge = Math.max(...theirs.map((r) => r.floorplan!.mapPosition!.x + width(r)));
    dx = edge + MAP_GAP_M - Math.min(...ours.map((r) => r.floorplan!.mapPosition!.x));
    dy = Math.min(...theirs.map((r) => r.floorplan!.mapPosition!.y)) - Math.min(...ours.map((r) => r.floorplan!.mapPosition!.y));
  }
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const rooms = merged.rooms.map((r) => {
    const at = r.floorplan?.mapPosition;
    if (!brought.has(r.id) || !at || !floorFor.has(at.floorId)) return r;
    return { ...r, floorplan: { ...r.floorplan!, mapPosition: { floorId: floorFor.get(at.floorId)!, x: round(at.x + dx), y: round(at.y + dy) } } };
  });
  const sourceAnchor = source.floorplan?.mazemap;
  const mazemap = target.floorplan?.mazemap ?? (sourceAnchor ? { ...sourceAnchor, x: round(sourceAnchor.x + dx), y: round(sourceAnchor.y + dy) } : undefined);
  return {
    ...merged,
    rooms,
    floorplan: {
      wallThicknessM: target.floorplan?.wallThicknessM ?? source.floorplan!.wallThicknessM,
      floors,
      ...(mazemap ? { mazemap } : {})
    }
  };
}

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

/**
 * Both lists of photos, without repeats (a duplicated room shares its original's photos). Copies marked up
 * differently are both kept, so nobody's annotations are lost; a copy with none gives way to one with some.
 */
export function combinePhotos(...lists: Array<VenuePhoto[] | undefined>): { photos?: VenuePhoto[] } {
  const photos: VenuePhoto[] = [];
  const marks = (p: VenuePhoto) => JSON.stringify(p.annotations ?? []);
  for (const p of lists.flatMap((l) => l ?? [])) {
    const copies = photos.filter((q) => q.key === p.key);
    if (copies.length && (!p.annotations?.length || copies.some((q) => marks(q) === marks(p)))) continue;
    const plain = copies.find((q) => !q.annotations?.length);
    if (plain) {
      photos[photos.indexOf(plain)] = { ...plain, annotations: p.annotations };
      continue;
    }
    photos.push(photos.some((q) => q.id === p.id) ? { ...p, id: crypto.randomUUID() } : p);
  }
  return photos.length ? { photos } : {};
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
    // Two rooms with the same name stay apart, named so you can tell them apart.
    return arrived(room, id, names.has(key(room.name)) ? `${room.name} (${source.name})` : room.name);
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

  const merged: Venue = {
    ...target,
    logoKey: target.logoKey ?? source.logoKey ?? null,
    address: target.address ?? source.address,
    phone: target.phone ?? source.phone,
    email: target.email ?? source.email,
    notes: combineText(target.notes, source.notes),
    fields: combineFields(target.fields, source.fields),
    ...combinePhotos(target.photos, source.photos),
    rooms,
    ...(signage ? { signage } : {})
  };
  return withSourceMap(target, source, merged, new Set(incoming.map((r) => r.id)));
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
    fields: combineFields(room.fields, [...contact, ...source.fields]),
    ...combinePhotos(room.photos, source.photos)
  };
  if (source.signage && !(room.signage && keepRoomPack)) room = { ...room, signage: packAsRoomPack(source.signage, source.name) };

  let rest = source.rooms;
  const only = source.rooms.length === 1 ? source.rooms[0] : null;
  let foldedPlan = false;
  if (only && !(room.floorplan && only.floorplan) && !(room.signage && only.signage)) {
    const takesId = !existing && !ids.has(only.id);
    foldedPlan = Boolean(only.floorplan);
    room = {
      ...room,
      // A new room takes the folded room's id, so plans made from its floor plan still find it; otherwise
      // the folded room's id is kept as a former id, for the same reason.
      ...(takesId ? { id: only.id } : { formerIds: [...new Set([...(room.formerIds ?? []), ...(only.formerIds ?? []), only.id])] }),
      notes: combineText(room.notes, only.notes),
      fields: combineFields(room.fields, only.fields),
      ...combinePhotos(room.photos, only.photos),
      ...(only.floorplan ? { floorplan: only.floorplan } : {}),
      ...(only.signage ? { signage: only.signage } : {})
    };
    rest = [];
  }
  // A folded floor plan carries the room's name.
  if (room.floorplan) room = withRoomName(room, room.name);
  ids.add(room.id);
  taken.add(key(room.name));

  const separate: VenueRoom[] = rest.map((r) =>
    arrived(
      r,
      ids.has(r.id) ? crypto.randomUUID() : r.id,
      freeName(key(r.name).includes(key(source.name)) ? r.name : `${source.name} – ${r.name}`, taken)
    )
  );

  const merged: Venue = {
    ...target,
    rooms: [...(existing ? target.rooms.map((r) => (r.id === existing.id ? room : r)) : [...target.rooms, room]), ...separate]
  };
  // Rooms that brought a floor plan from the source keep their place on its map.
  return withSourceMap(target, source, merged, new Set([...(foldedPlan ? [room.id] : []), ...separate.map((r) => r.id)]));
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
  // A pack coming from the other room stops printing that room's old name.
  const signage = into.signage ?? (from.signage ? packForRoom(from.signage, from.name, into.name) : undefined);
  const dropped = id === from.id ? into.id : from.id;
  const formerIds = [...new Set([...(into.formerIds ?? []), ...(from.formerIds ?? []), dropped])];
  const merged: VenueRoom = withRoomName({
    id,
    name: into.name,
    formerIds,
    notes: combineText(into.notes, from.notes),
    fields: combineFields(into.fields, from.fields),
    ...combinePhotos(into.photos, from.photos),
    ...(floorplan ? { floorplan } : {}),
    ...(signage ? { signage } : {})
  }, into.name);
  const rooms = venue.rooms.filter((r) => r.id !== from.id).map((r) => (r.id === into.id ? merged : r));
  return { venue: { ...venue, rooms: relinkDoors(rooms, dropped, id) }, roomId: id };
}
