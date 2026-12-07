/**
 * What moves along with a picked room: the rest of its venue-map group, its fixtures (pillars, bars,
 * keep-clear zones…) and the tables, seating and labels standing in it. Dragging, the arrow keys and
 * Align / Distribute all go by this, so a room never leaves its furniture behind.
 */
import { objectBox, type Point } from "@/lib/floorplans/geometry";
import { isLockedObject, pointInPolygon, roomWorldPoints } from "@/lib/floorplans/room";
import type { FloorplanCanvasObject, FloorplanRoomObject } from "@/types";

export type MoveOptions = {
  /** Leave what stands in the room behind (Alt-drag: move just the walls). Fixtures still follow. */
  wallsOnly?: boolean;
  /** The venue map: rooms are moved on their own (their contents aren't shown there). */
  rigidRooms?: boolean;
  /** Bring the rest of a room's venue-map group too (as a drag does). */
  withGroup?: boolean;
};

/**
 * The objects moved when `ids` are moved, as they are now, keyed by id. Locked rooms and their fixtures
 * stay put even when picked.
 */
export function movingObjects(
  ids: Iterable<string>,
  objects: FloorplanCanvasObject[],
  options: MoveOptions = {}
): Map<string, FloorplanCanvasObject> {
  const picked = new Set(ids);
  const start = new Map<string, FloorplanCanvasObject>();
  for (const o of objects) if (picked.has(o.id) && !isLockedObject(o, objects)) start.set(o.id, o);
  if (options.withGroup ?? true) {
    const groups = new Set<string>();
    start.forEach((o) => {
      if (o.type === "room" && o.group) groups.add(o.group);
    });
    if (groups.size) {
      for (const o of objects) {
        if (o.type === "room" && o.group && groups.has(o.group) && !start.has(o.id) && !isLockedObject(o, objects)) start.set(o.id, o);
      }
    }
  }
  const rooms = Array.from(start.values()).filter((o): o is FloorplanRoomObject => o.type === "room");
  for (const [id, extra] of companions(rooms, objects, options, start)) start.set(id, extra);
  return start;
}

/**
 * For each room in `rooms`, the objects that go with it (fixtures, then what stands in it), skipping any in
 * `skip`. Each companion is listed once, under the first room it belongs to.
 */
export function roomCompanions(
  rooms: FloorplanRoomObject[],
  objects: FloorplanCanvasObject[],
  options: MoveOptions = {},
  skip: { has(id: string): boolean } = new Set<string>()
): Map<string, string> {
  const owner = new Map<string, string>();
  const ids = new Set(rooms.map((r) => r.id));
  for (const o of objects) {
    if (o.roomId && ids.has(o.roomId) && !skip.has(o.id)) owner.set(o.id, o.roomId);
  }
  if (rooms.length && !options.wallsOnly && !options.rigidRooms) {
    const floors = rooms.map((r) => ({ id: r.id, poly: roomWorldPoints(r) }));
    for (const o of objects) {
      if (owner.has(o.id) || skip.has(o.id) || ids.has(o.id) || o.type === "room" || isLockedObject(o, objects)) continue;
      const b = objectBox(o);
      const centre: Point = { x: b.cx, y: b.cy };
      const floor = floors.find((f) => pointInPolygon(centre, f.poly));
      if (floor) owner.set(o.id, floor.id);
    }
  }
  return owner;
}

function companions(
  rooms: FloorplanRoomObject[],
  objects: FloorplanCanvasObject[],
  options: MoveOptions,
  start: Map<string, FloorplanCanvasObject>
): Map<string, FloorplanCanvasObject> {
  const owner = roomCompanions(rooms, objects, options, start);
  const byId = new Map(objects.map((o) => [o.id, o]));
  const out = new Map<string, FloorplanCanvasObject>();
  owner.forEach((_, id) => {
    const o = byId.get(id);
    if (o) out.set(id, o);
  });
  return out;
}

/**
 * Move picked objects by their own offsets (`shift` by id), taking each room's fixtures and contents with
 * it. Objects that are neither picked nor go with a picked room are left alone.
 */
export function shiftWithRooms(
  objects: FloorplanCanvasObject[],
  shift: Map<string, Point>,
  options: MoveOptions = {}
): FloorplanCanvasObject[] {
  shift = new Map(shift);
  // The rest of a venue-map group goes the same way as the room picked from it.
  if (options.withGroup ?? true) {
    for (const o of objects) {
      if (o.type !== "room" || !o.group || shift.has(o.id) || isLockedObject(o, objects)) continue;
      const mate = objects.find((r) => r.type === "room" && r.group === o.group && shift.has(r.id));
      if (mate) shift.set(o.id, shift.get(mate.id)!);
    }
  }
  const rooms = objects.filter((o): o is FloorplanRoomObject => o.type === "room" && shift.has(o.id));
  const owner = roomCompanions(rooms, objects, options, shift);
  return objects.map((o) => {
    const d = shift.get(o.id) ?? (owner.has(o.id) ? shift.get(owner.get(o.id)!) : undefined);
    if (!d || (!d.x && !d.y)) return o;
    return { ...o, x: o.x + d.x, y: o.y + d.y } as FloorplanCanvasObject;
  });
}
