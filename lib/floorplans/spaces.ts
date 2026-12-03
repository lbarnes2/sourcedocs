/**
 * Rooms side by side on a plan: which room each doorway opens into, the gap a doorway makes in the
 * wall facing it, what a door's label says, and seats, floor area and exits counted room by room.
 *
 * Nothing is stored about how rooms connect: a doorway opens into whichever room's wall faces it
 * across the wall gap, so it follows the rooms as they're moved, added and taken away.
 */
import { objectBox, tableSeatCount } from "@/lib/floorplans/geometry";
import { clampOffset, roomOpenings, roomWalls } from "@/lib/floorplans/openings";
import { pointInPolygon, polygonArea, roomWorldPoints } from "@/lib/floorplans/room";
import { seatingSeatCount } from "@/lib/floorplans/seating";
import type { FloorplanCanvasObject, FloorplanOpening, FloorplanRoomObject } from "@/types";

/** Facing walls further apart than this (metres) aren't one wall between two rooms. */
const MAX_WALL_GAP_M = 1;

/** A doorway in one room that opens into another room on the plan. */
export type DoorLink = {
  roomId: string;
  openingId: string;
  /** The room on the other side. */
  toRoomId: string;
  /** Where the doorway meets the other room's wall: wall index, distance along it, width. */
  wall: number;
  offset: number;
  width: number;
  /** The other room's own opening at the same place, when both rooms have the doorway drawn. */
  matchedOpeningId: string | null;
};

export const linkKey = (roomId: string, openingId: string) => `${roomId}:${openingId}`;

const isRoom = (o: FloorplanCanvasObject): o is FloorplanRoomObject => o.type === "room";

/** Doorways (not windows) whose wall faces another room's wall within the wall gap, over that wall. */
export function doorLinks(objects: FloorplanCanvasObject[], unitsPerMetre: number | null | undefined): DoorLink[] {
  const rooms = objects.filter(isRoom);
  if (rooms.length < 2) return [];
  const upm = unitsPerMetre ?? 24;
  const maxGap = upm * MAX_WALL_GAP_M;
  const slack = upm * 0.05;
  const framed = rooms.map((room) => ({ room, walls: roomWalls(room) }));
  const out: DoorLink[] = [];
  for (const a of framed) {
    if (!a.room.openings?.length) continue;
    for (const g of roomOpenings(a.room, a.walls)) {
      if (g.opening.kind === "window") continue;
      let best: { gap: number; link: DoorLink } | null = null;
      for (const b of framed) {
        if (b === a) continue;
        for (let i = 0; i < b.walls.length; i += 1) {
          const w = b.walls[i];
          if (w.len <= 0) continue;
          // Facing walls: the rooms are on opposite sides, so their inward normals point opposite ways.
          if (g.wall.nx * w.nx + g.wall.ny * w.ny > -0.99) continue;
          // How far the other wall is, going out of this room.
          const gap = -((w.a.x - g.centre.x) * g.wall.nx + (w.a.y - g.centre.y) * g.wall.ny);
          if (gap < -slack || gap > maxGap) continue;
          const along = (g.centre.x - w.a.x) * w.ux + (g.centre.y - w.a.y) * w.uy;
          if (along < 0 || along > w.len) continue;
          if (best && gap >= best.gap) continue;
          const width = Math.min(g.width, w.len);
          const offset = clampOffset(w.len, width, along);
          const matched = (b.room.openings ?? []).find((o) => {
            if (o.wall !== i || o.kind === "window") return false;
            const ow = Math.min(o.width, w.len);
            return Math.abs(clampOffset(w.len, ow, o.offset) - offset) < (ow + width) / 2;
          });
          best = {
            gap,
            link: {
              roomId: a.room.id,
              openingId: g.opening.id,
              toRoomId: b.room.id,
              wall: i,
              offset,
              width,
              matchedOpeningId: matched?.id ?? null
            }
          };
        }
      }
      if (best) out.push(best.link);
    }
  }
  return out;
}

/**
 * The doorways other rooms open into each room, as plain openings for drawing its walls (so the wall
 * facing a door has a gap in it). Doorways both rooms already have drawn aren't added again.
 */
export function borrowedOpenings(links: DoorLink[]): Map<string, FloorplanOpening[]> {
  const out = new Map<string, FloorplanOpening[]>();
  for (const l of links) {
    if (l.matchedOpeningId) continue;
    const list = out.get(l.toRoomId) ?? [];
    list.push({ id: `${l.roomId}~${l.openingId}`, kind: "opening", wall: l.wall, offset: l.offset, width: l.width });
    out.set(l.toRoomId, list);
  }
  return out;
}

/** The room as drawn: its own openings plus the doorways other rooms open into it. */
export function withBorrowedOpenings(room: FloorplanRoomObject, borrowed: Map<string, FloorplanOpening[]>): FloorplanRoomObject {
  const extra = borrowed.get(room.id);
  return extra?.length ? { ...room, openings: [...(room.openings ?? []), ...extra] } : room;
}

/** True for an opening added by `borrowedOpenings` (drawn, but not the room's own). */
export const isBorrowedOpening = (o: FloorplanOpening) => o.id.includes("~");

/**
 * Where each doorway goes on this plan, by `linkKey`: the room object on the other side. A room lined
 * up against the wall wins; otherwise the room the door "leads to", if that room is on the plan.
 */
export function doorDestinations(objects: FloorplanCanvasObject[], links: DoorLink[]): Map<string, FloorplanRoomObject> {
  const rooms = objects.filter(isRoom);
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const out = new Map<string, FloorplanRoomObject>();
  for (const l of links) {
    const to = byId.get(l.toRoomId);
    if (to) out.set(linkKey(l.roomId, l.openingId), to);
  }
  for (const room of rooms) {
    for (const o of room.openings ?? []) {
      const key = linkKey(room.id, o.id);
      if (out.has(key) || !o.leadsTo || o.leadsTo === "outside") continue;
      const to = rooms.find((r) => r !== room && r.source?.templateId === o.leadsTo && r.source?.venueId === room.source?.venueId);
      if (to) out.set(key, to);
    }
  }
  return out;
}

/** Venue room id → name, for "To Atrium" labels on doors whose room isn't on the plan. */
export type RoomNames = Record<string, string>;

/**
 * What a doorway's label says on the plan: the user's own label; otherwise "Exit", and where it goes
 * when that room isn't drawn beside it ("To Atrium", "Exit to Atrium", "Outside").
 */
export function openingLabel(o: FloorplanOpening, opensIntoDrawnRoom: boolean, names?: RoomNames | null): string {
  const own = o.label?.trim();
  if (own) return own;
  if (o.kind === "window") return "";
  if (opensIntoDrawnRoom || !o.leadsTo) return o.exit ? "Exit" : "";
  if (o.leadsTo === "outside") return o.exit ? "Exit" : "Outside";
  const name = names?.[o.leadsTo]?.trim();
  if (!name) return o.exit ? "Exit" : "";
  return o.exit ? `Exit to ${name}` : `To ${name}`;
}

/** Labels for every opening on the plan, by `linkKey`. */
export function planOpeningLabels(objects: FloorplanCanvasObject[], links: DoorLink[], names?: RoomNames | null): Map<string, string> {
  const linked = new Set(links.map((l) => linkKey(l.roomId, l.openingId)));
  const out = new Map<string, string>();
  for (const room of objects.filter(isRoom)) {
    for (const o of room.openings ?? []) {
      const key = linkKey(room.id, o.id);
      out.set(key, openingLabel(o, linked.has(key), names));
    }
  }
  return out;
}

/** One room counted on its own. */
export type RoomSpace = {
  room: FloorplanRoomObject;
  seats: number;
  /** Plan units². */
  area: number;
  /** The room's own doorways marked as exits. */
  exits: number;
  exitWidth: number;
  /** Tables and seating blocks standing in the room. */
  furniture: string[];
};

/**
 * Seats, floor area and exits room by room, for the rooms that count (not context rooms). Tables and
 * seating belong to the room their centre is in.
 */
export function roomSpaces(objects: FloorplanCanvasObject[]): RoomSpace[] {
  const rooms = objects.filter((o): o is FloorplanRoomObject => o.type === "room" && !o.context);
  const spaces: RoomSpace[] = rooms.map((room) => {
    const exits = roomOpenings(room).filter((g) => g.opening.exit && g.opening.kind !== "window");
    return {
      room,
      seats: 0,
      area: polygonArea(room.points),
      exits: exits.length,
      exitWidth: exits.reduce((sum, g) => sum + g.width, 0),
      furniture: []
    };
  });
  if (!spaces.length) return spaces;
  const outlines = spaces.map((s) => roomWorldPoints(s.room));
  for (const o of objects) {
    if (o.type !== "table" && o.type !== "seating") continue;
    const box = objectBox(o);
    const i = outlines.findIndex((pts) => pointInPolygon({ x: box.cx, y: box.cy }, pts));
    if (i < 0) continue;
    spaces[i].seats += o.type === "table" ? tableSeatCount(o) : seatingSeatCount(o);
    spaces[i].furniture.push(o.id);
  }
  return spaces;
}

/**
 * Exits for the plan as a whole: doorways marked as exits in the rooms that count, except those
 * opening into another room that counts (they lead from one counted room to the next, not out).
 */
export function planExitOpenings(objects: FloorplanCanvasObject[], links: DoorLink[]) {
  const destinations = doorDestinations(objects, links);
  return objects.flatMap((o) =>
    o.type === "room" && !o.context
      ? roomOpenings(o)
          .filter((g) => g.opening.exit && g.opening.kind !== "window")
          .filter((g) => {
            const to = destinations.get(linkKey(o.id, g.opening.id));
            return !to || to.context;
          })
          .map((g) => ({ room: o, g }))
      : []
  );
}
