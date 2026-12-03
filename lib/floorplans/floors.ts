/**
 * Which venue-map floor each room on a plan is on, and splitting a plan into a page per floor for print.
 *
 * Nothing about floors is stored on the plan: a room's floor is wherever its template sits on its venue's
 * map, so it follows the map.
 */
import { objectBox } from "@/lib/floorplans/geometry";
import { pointInPolygon, roomWorldPoints } from "@/lib/floorplans/room";
import type { FloorplanCanvasObject, FloorplanRoomObject, FloorplanVenue } from "@/types";

export type RoomFloor = { key: string; name: string; order: number };
/** Plan room id → its floor. Rooms not on a venue map are left out. */
export type RoomFloors = Record<string, RoomFloor>;

/** The floor of each plan room that came from a venue room placed on the venue's map. */
export function planRoomFloors(objects: FloorplanCanvasObject[], venues: FloorplanVenue[]): RoomFloors {
  const out: RoomFloors = {};
  const used = venues.filter((v) => objects.some((o) => o.type === "room" && o.source?.venueId === v.id));
  for (const o of objects) {
    if (o.type !== "room" || !o.source) continue;
    const vi = used.findIndex((v) => v.id === o.source?.venueId);
    const venue = used[vi];
    const floorId = venue?.rooms.find((r) => r.id === o.source?.templateId)?.mapPosition?.floorId;
    const fi = venue?.floors?.findIndex((f) => f.id === floorId) ?? -1;
    if (!venue || fi < 0) continue;
    const floor = venue.floors![fi];
    out[o.id] = {
      key: `${venue.id}:${floor.id}`,
      // With rooms from two venues, say which venue's floor it is.
      name: used.length > 1 ? `${venue.name}, ${floor.name}` : floor.name,
      order: vi * 1000 + fi
    };
  }
  return out;
}

/** How many floors a plan's rooms are on. */
export function planFloorCount(floors: RoomFloors): number {
  return new Set(Object.values(floors).map((f) => f.key)).size;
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
export function floorPages(objects: FloorplanCanvasObject[], floors: RoomFloors): FloorPage[] | null {
  if (planFloorCount(floors) < 2) return null;
  const rooms = objects.filter((o): o is FloorplanRoomObject => o.type === "room");
  const outlines = rooms.map((r) => ({ room: r, points: roomWorldPoints(r) }));
  /** The floor key (or "" for a room on no floor) each object goes with; undefined for outside every room. */
  const keyOf = (o: FloorplanCanvasObject): string | undefined => {
    if (o.type === "room") return floors[o.id]?.key ?? "";
    if (o.roomId && rooms.some((r) => r.id === o.roomId)) return floors[o.roomId]?.key ?? "";
    const b = objectBox(o);
    // Context rooms (an atrium around the others, say) give way to a plan room the object is in.
    const inside = outlines.filter((x) => pointInPolygon({ x: b.cx, y: b.cy }, x.points));
    const hit = inside.find((x) => !x.room.context) ?? inside[0];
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
