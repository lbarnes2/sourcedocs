/**
 * Which venue-map floor each room on a plan is on, and splitting a plan into a page per floor for print.
 *
 * Nothing about floors is stored on the plan: a room's floor is wherever its template sits on its venue's
 * map, so it follows the map.
 */
import { objectBox } from "@/lib/floorplans/geometry";
import { pointInPolygon, roomWorldPoints, type Point } from "@/lib/floorplans/room";
import { findRoomHome } from "@/lib/floorplans/roomTemplates";
import type { FloorplanCanvasObject, FloorplanRoomObject, FloorplanVenue } from "@/types";

/** `name` is for page titles (with the venue's name when the plan uses two venues); `floor` is just the floor's. */
export type RoomFloor = { key: string; name: string; floor: string; order: number };
/** Plan room id → its floor. Rooms not on a venue map are left out. */
export type RoomFloors = Record<string, RoomFloor>;

/**
 * The floor of each plan room that came from a venue room placed on the venue's map. Rooms are found by
 * their own id (their venue may since have been merged into another), or through the room they were
 * combined or merged into.
 */
export function planRoomFloors(objects: FloorplanCanvasObject[], venues: FloorplanVenue[]): RoomFloors {
  const out: RoomFloors = {};
  const homes = new Map<string, NonNullable<ReturnType<typeof findRoomHome>>>();
  for (const o of objects) {
    if (o.type !== "room" || !o.source) continue;
    const home = findRoomHome(venues, o.source);
    if (home) homes.set(o.id, home);
  }
  const used = [...new Map([...homes.values()].map((h) => [h.venue.id, h.venue])).values()];
  for (const [roomId, { venue, template }] of homes) {
    const vi = used.indexOf(venue);
    const floorId = template.mapPosition?.floorId;
    const fi = venue.floors?.findIndex((f) => f.id === floorId) ?? -1;
    if (fi < 0) continue;
    const floor = venue.floors![fi];
    out[roomId] = {
      key: `${venue.id}:${floor.id}`,
      // With rooms from two venues, say which venue's floor it is.
      name: used.length > 1 ? `${venue.name}, ${floor.name}` : floor.name,
      floor: floor.name,
      order: vi * 1000 + fi
    };
  }
  return out;
}

/** How many floors a plan's rooms are on. */
export function planFloorCount(floors: RoomFloors): number {
  return new Set(Object.values(floors).map((f) => f.key)).size;
}

/** How far outside a room's walls something can stand and still count as in it (metres): a wall gap. */
const REACH_M = 1;

function distanceToOutline(p: Point, pts: Point[]): number {
  let best = Infinity;
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  });
  return best;
}

export interface FloorPage {
  /** The floor's name ("Other rooms" for rooms on no floor); null when the plan is printed as one page. */
  floor: string | null;
  objects: FloorplanCanvasObject[];
}

/**
 * The plan split into a page per floor, lowest first: each floor's rooms, the fixtures that belong to them
 * and whatever stands inside them. Rooms on no floor (and what's in them) get an "Other rooms" page; other
 * things outside every room, such as notes, go on every page. Null when the rooms are on fewer than two floors.
 */
export function floorPages(
  objects: FloorplanCanvasObject[],
  floors: RoomFloors,
  unitsPerMetre?: number | null
): FloorPage[] | null {
  if (planFloorCount(floors) < 2) return null;
  const rooms = objects.filter((o): o is FloorplanRoomObject => o.type === "room");
  const outlines = rooms.map((r) => ({ room: r, points: roomWorldPoints(r) }));
  const reach = REACH_M * (unitsPerMetre && unitsPerMetre > 0 ? unitsPerMetre : 24);
  /** The floor key (or "" for a room on no floor) each object goes with; undefined for outside every room. */
  const keyOf = (o: FloorplanCanvasObject): string | undefined => {
    if (o.type === "room") return floors[o.id]?.key ?? "";
    if (o.roomId && rooms.some((r) => r.id === o.roomId)) return floors[o.roomId]?.key ?? "";
    const b = objectBox(o);
    // Context rooms (an atrium around the others, say) give way to a plan room the object is in.
    const c = { x: b.cx, y: b.cy };
    const inside = outlines.filter((x) => pointInPolygon(c, x.points));
    // Something standing across a wall (seating across an open partition, centred in the wall gap) goes
    // with the nearest room within reach of its middle.
    const near = inside.length
      ? null
      : outlines
          .map((x) => ({ x, d: distanceToOutline(c, x.points) }))
          .filter((e) => e.d <= reach)
          .sort((p, q) => Number(Boolean(p.x.room.context)) - Number(Boolean(q.x.room.context)) || p.d - q.d)[0]?.x;
    const hit = inside.find((x) => !x.room.context) ?? inside[0] ?? near;
    return hit ? (floors[hit.room.id]?.key ?? "") : undefined;
  };
  const keys = objects.map(keyOf);
  const order = [...new Map(Object.values(floors).map((f) => [f.key, f])).values()].sort((a, b) => a.order - b.order);
  const pages: FloorPage[] = order.map((f) => ({
    floor: f.name,
    objects: objects.filter((_, i) => keys[i] === f.key || keys[i] === undefined)
  }));
  const loose = objects.filter((_, i) => keys[i] === "");
  if (loose.length) pages.push({ floor: "Other rooms", objects: objects.filter((_, i) => keys[i] === "" || keys[i] === undefined) });
  return pages;
}
