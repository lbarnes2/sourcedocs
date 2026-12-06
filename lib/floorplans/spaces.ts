/**
 * Rooms side by side on a plan: which room each doorway opens into, the gap a doorway makes in the
 * wall facing it, what a door's label says, partitions (openable walls) and the spaces they make, and
 * seats, floor area and exits counted space by space.
 *
 * Nothing is stored about how rooms connect: a doorway or partition meets whichever room's wall faces
 * it across the wall gap, so it follows the rooms as they're moved, added and taken away.
 */
import { objectBox, tableSeatCount } from "@/lib/floorplans/geometry";
import { clampOffset, nearestWall, roomOpenings, roomWalls, type WallFrame } from "@/lib/floorplans/openings";
import { pointInPolygon, polygonArea, roomFromWorldPoints, roomWorldPoints, type Point } from "@/lib/floorplans/room";
import { seatingSeats } from "@/lib/floorplans/seating";
import type { FloorplanCanvasObject, FloorplanOpening, FloorplanRoomObject } from "@/types";

/** Facing walls further apart than this (metres) aren't one wall between two rooms. */
const MAX_WALL_GAP_M = 1;

/** A doorway or partition in one room that meets another room's wall on the plan. */
export type DoorLink = {
  roomId: string;
  openingId: string;
  /** The room on the other side. */
  toRoomId: string;
  /** Where the doorway meets the other room's wall: wall index, distance along it, width. */
  wall: number;
  offset: number;
  width: number;
  /** The other room's own opening at the same place, when both rooms have it drawn. */
  matchedOpeningId: string | null;
  /** A partition (openable wall), not a doorway. */
  partition: boolean;
  /** Partitions: open on this plan (set open on either side). */
  open: boolean;
  /** Open partitions: the floor across the wall gap. Only one side of a matched pair has it. */
  strip: Point[] | null;
  /**
   * The stretch of the opening that faces the other room's wall: its ends on this room's wall, the points
   * facing them on the other room's wall, and where it sits along this room's wall. A partition only
   * opens over this stretch; the rest of it faces nothing and stays wall.
   */
  ends: [Point, Point];
  across: [Point, Point];
  span: { offset: number; width: number };
};

export const linkKey = (roomId: string, openingId: string) => `${roomId}:${openingId}`;

const isRoom = (o: FloorplanCanvasObject): o is FloorplanRoomObject => o.type === "room";
const isPartitionKind = (o: FloorplanOpening) => o.kind === "partition";

/** A point projected onto a wall, kept within its ends. */
function onWall(w: WallFrame, p: Point): Point {
  const t = Math.max(0, Math.min(w.len, (p.x - w.a.x) * w.ux + (p.y - w.a.y) * w.uy));
  return { x: w.a.x + w.ux * t, y: w.a.y + w.uy * t };
}

/**
 * Doorways and partitions (not windows) whose wall faces another room's wall within the wall gap, over
 * that wall. A partition pairs with a partition the other room has at the same place.
 */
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
      const partition = isPartitionKind(g.opening);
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
          // The stretch of the opening that faces this wall, along each wall.
          const tOwn = (p: Point) => (p.x - g.wall.a.x) * g.wall.ux + (p.y - g.wall.a.y) * g.wall.uy;
          const tOther = (p: Point) => (p.x - w.a.x) * w.ux + (p.y - w.a.y) * w.uy;
          const across: [Point, Point] = [onWall(w, g.start), onWall(w, g.end)];
          const ends: [Point, Point] = [onWall(g.wall, across[0]), onWall(g.wall, across[1])];
          const own = [tOwn(ends[0]), tOwn(ends[1])];
          const other = [tOther(across[0]), tOther(across[1])];
          // Doors are small: they cut their own width. Partitions open only where the walls face.
          const width = partition ? Math.abs(other[1] - other[0]) : Math.min(g.width, w.len);
          if (width <= 0) continue;
          const offset = partition ? (other[0] + other[1]) / 2 : clampOffset(w.len, width, along);
          const matched = (b.room.openings ?? []).find((o) => {
            if (o.wall !== i || o.kind === "window" || isPartitionKind(o) !== partition) return false;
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
              matchedOpeningId: matched?.id ?? null,
              partition,
              open: false,
              strip: null,
              ends,
              across,
              span: { offset: (own[0] + own[1]) / 2, width: Math.abs(own[1] - own[0]) }
            }
          };
        }
      }
      if (best) out.push(best.link);
    }
  }
  // Partitions: open when either side is set open; one side of a pair draws the floor across the gap.
  const byId = new Map(rooms.map((r) => [r.id, r]));
  for (const l of out) {
    if (!l.partition) continue;
    const own = byId.get(l.roomId)?.openings?.find((o) => o.id === l.openingId);
    const partner = l.matchedOpeningId ? byId.get(l.toRoomId)?.openings?.find((o) => o.id === l.matchedOpeningId) : undefined;
    l.open = Boolean(own?.open || partner?.open);
    if (l.open && (!l.matchedOpeningId || l.roomId < l.toRoomId)) l.strip = [l.ends[0], l.ends[1], l.across[1], l.across[0]];
  }
  return out;
}

/**
 * The doorways (and open partitions) other rooms have into each room, as plain openings for drawing its
 * walls, so the wall facing them has a gap in it. Ones both rooms already have drawn aren't added again.
 */
export function borrowedOpenings(links: DoorLink[]): Map<string, FloorplanOpening[]> {
  const out = new Map<string, FloorplanOpening[]>();
  for (const l of links) {
    if (l.matchedOpeningId || (l.partition && !l.open)) continue;
    const list = out.get(l.toRoomId) ?? [];
    list.push({ id: `${l.roomId}~${l.openingId}`, kind: "opening", wall: l.wall, offset: l.offset, width: l.width });
    out.set(l.toRoomId, list);
  }
  return out;
}

/**
 * The room as drawn: its own openings plus the doorways other rooms open into it, with open partitions
 * cut down to the stretch facing the room next door (`open`, from `openPartitions`).
 */
export function withBorrowedOpenings(
  room: FloorplanRoomObject,
  borrowed: Map<string, FloorplanOpening[]>,
  open?: Map<string, { strip: Point[] | null; span: { offset: number; width: number } }>
): FloorplanRoomObject {
  const extra = borrowed.get(room.id);
  const own = (room.openings ?? []).map((o) => {
    const span = open?.get(linkKey(room.id, o.id))?.span;
    return span ? { ...o, offset: span.offset, width: span.width } : o;
  });
  return extra?.length || open ? { ...room, openings: [...own, ...(extra ?? [])] } : room;
}

/** True for an opening added by `borrowedOpenings` (drawn, but not the room's own). */
export const isBorrowedOpening = (o: FloorplanOpening) => o.id.includes("~");

/**
 * How each partition is drawn, by `linkKey`: open (no wall, and `strip` is the floor across the gap,
 * for the side that draws it). A partition missing here is closed: open ones with no room on the other
 * side stay closed.
 */
export function openPartitions(links: DoorLink[]): Map<string, { strip: Point[] | null; span: { offset: number; width: number } }> {
  const out = new Map<string, { strip: Point[] | null; span: { offset: number; width: number } }>();
  for (const l of links) {
    if (!l.partition || !l.open) continue;
    out.set(linkKey(l.roomId, l.openingId), { strip: l.strip, span: l.span });
  }
  return out;
}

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
      if (out.has(key) || !o.leadsTo || o.leadsTo === "outside" || isPartitionKind(o)) continue;
      // Room ids are unique across venues, so this still matches after one venue is merged into another.
      const to = rooms.find((r) => r !== room && r.source?.templateId === o.leadsTo);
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
  if (o.kind === "window" || isPartitionKind(o)) return "";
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

// ——— Joining outlines across open partitions ———

function signedArea(points: Point[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    s += p.x * q.y - q.x * p.y;
  }
  return s;
}

/** The same outline, going round the way every outline here goes (positive signed area). */
const oriented = (points: Point[]) => (signedArea(points) >= 0 ? points : [...points].reverse());

/** The edge of `pts` both points lie on, and how far along it each is. */
function edgeWith(pts: Point[], p1: Point, p2: Point, eps: number): { i: number; t1: number; t2: number } | null {
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len <= 0) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const place = (p: Point) => {
      const t = (p.x - a.x) * ux + (p.y - a.y) * uy;
      const off = Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux);
      return off <= eps && t >= -eps && t <= len + eps ? t : null;
    };
    const t1 = place(p1);
    const t2 = place(p2);
    if (t1 != null && t2 != null) return { i, t1, t2 };
  }
  return null;
}

function withoutRepeats(points: Point[], eps: number): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > eps) out.push(p);
  }
  while (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= eps) out.pop();
  return out;
}

/**
 * Two outlines joined across a partition: `a` is the partition's ends on P's boundary and `b` the
 * points facing them on Q's. The new outline follows P to the partition, crosses the wall gap, goes
 * all round Q and crosses back. Null if the points aren't where they should be.
 */
function joinAcross(P: Point[], Q: Point[], a: [Point, Point], b: [Point, Point], eps: number): Point[] | null {
  let [a1, a2] = a;
  let [b1, b2] = b;
  const e = edgeWith(P, a1, a2, eps);
  if (!e) return null;
  if (e.t1 > e.t2) {
    [a1, a2] = [a2, a1];
    [b1, b2] = [b2, b1];
  }
  const f = edgeWith(Q, b1, b2, eps);
  // Going round the same way, Q's facing wall runs the other way: b2 comes before b1 along it.
  if (!f || f.t2 > f.t1 + eps) return null;
  const qRound = [...Q.slice(f.i + 1), ...Q.slice(0, f.i + 1)];
  return withoutRepeats([...P.slice(0, e.i + 1), a1, b1, ...qRound, b2, a2, ...P.slice(e.i + 1)], eps);
}

/** One outline for rooms joined by open partitions, or null if they can't be joined into one. */
function joinedOutline(rooms: FloorplanRoomObject[], links: DoorLink[], eps: number): Point[] | null {
  const byId = new Map(rooms.map((r) => [r.id, r]));
  let outline = oriented(roomWorldPoints(rooms[0]));
  const joined = new Set([rooms[0].id]);
  let progress = true;
  while (joined.size < rooms.length && progress) {
    progress = false;
    for (const l of links) {
      const from = joined.has(l.roomId);
      const to = joined.has(l.toRoomId);
      if (from === to || !byId.has(l.roomId) || !byId.has(l.toRoomId)) continue;
      const next = from
        ? joinAcross(outline, oriented(roomWorldPoints(byId.get(l.toRoomId)!)), l.ends, l.across, eps)
        : joinAcross(outline, oriented(roomWorldPoints(byId.get(l.roomId)!)), l.across, l.ends, eps);
      if (!next) return null;
      outline = next;
      joined.add(from ? l.toRoomId : l.roomId);
      progress = true;
    }
  }
  return joined.size === rooms.length ? outline : null;
}

/** "Rooms 2–3" for Room 2 and Room 3; otherwise the names joined with "+". */
export function spaceName(rooms: FloorplanRoomObject[]): string {
  const names = rooms.map((r, i) => r.name?.trim() || `Room ${i + 1}`);
  if (names.length === 1) return names[0];
  const parts = names.map((n) => /^(.*\S)\s+(\d+)$/.exec(n));
  const prefix = parts[0]?.[1];
  if (prefix && parts.every((m) => m && m[1] === prefix)) {
    const nums = parts.map((m) => Number(m![2])).sort((x, y) => x - y);
    const run = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
    return run ? `${prefix}s ${nums[0]}–${nums[nums.length - 1]}` : `${prefix}s ${nums.join(", ")}`;
  }
  return names.join(" + ");
}

/** One space counted on its own: a room, or rooms joined by open partitions. */
export type RoomSpace = {
  rooms: FloorplanRoomObject[];
  name: string;
  /** The space's outline on the plan: the joined outline when it's several rooms and they join cleanly. */
  outline: Point[];
  /** Several rooms, and `outline` is all of them joined. */
  joined: boolean;
  /** Plan units². */
  area: number;
  seats: number;
  /** Its rooms' own doorways marked as exits (not those between its rooms). */
  exits: number;
  exitWidth: number;
  /** Tables and seating blocks standing in the space. */
  furniture: string[];
};

/**
 * Seats, floor area and exits space by space, for the rooms that count (not context rooms). Rooms with
 * an open partition between them are one space. Tables and seating belong to the space their centre is in.
 */
export function roomSpaces(objects: FloorplanCanvasObject[], unitsPerMetre: number | null | undefined): RoomSpace[] {
  const rooms = objects.filter((o): o is FloorplanRoomObject => o.type === "room" && !o.context);
  if (!rooms.length) return [];
  const counted = new Set(rooms.map((r) => r.id));
  const links = doorLinks(objects, unitsPerMetre);
  const joins = links.filter((l) => l.partition && l.open && counted.has(l.roomId) && counted.has(l.toRoomId));

  // Group the rooms joined by open partitions.
  const parent = new Map(rooms.map((r) => [r.id, r.id]));
  const find = (id: string): string => {
    let p = parent.get(id)!;
    while (p !== parent.get(p)) p = parent.get(p)!;
    parent.set(id, p);
    return p;
  };
  for (const l of joins) parent.set(find(l.roomId), find(l.toRoomId));
  const groups = new Map<string, FloorplanRoomObject[]>();
  for (const r of rooms) {
    const key = find(r.id);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  const destinations = doorDestinations(objects, links);
  const eps = (unitsPerMetre ?? 24) * 0.02;
  const spaces = [...groups.values()].map((members) => {
    const ids = new Set(members.map((r) => r.id));
    const strips = joins.filter((l) => ids.has(l.roomId) && l.strip).map((l) => l.strip!);
    const exits = members.flatMap((r) =>
      roomOpenings(r).filter((g) => {
        if (!g.opening.exit || g.opening.kind === "window" || isPartitionKind(g.opening)) return false;
        const to = destinations.get(linkKey(r.id, g.opening.id));
        return !to || !ids.has(to.id);
      })
    );
    const outlines = members.map(roomWorldPoints);
    const joinedPts = members.length > 1 ? joinedOutline(members, joins, eps) : null;
    return {
      space: {
        rooms: members,
        name: spaceName(members),
        outline: joinedPts ?? outlines[0],
        joined: Boolean(joinedPts),
        area: members.reduce((sum, r) => sum + polygonArea(r.points), 0) + strips.reduce((sum, s) => sum + polygonArea(s), 0),
        seats: 0,
        exits: exits.length,
        exitWidth: exits.reduce((sum, g) => sum + g.width, 0),
        furniture: [] as string[]
      },
      inside: [...outlines, ...strips]
    };
  });

  const spaceAt = (p: Point) => spaces.find((s) => s.inside.some((pts) => pointInPolygon(p, pts)));
  for (const o of objects) {
    if (o.type !== "table" && o.type !== "seating") continue;
    const box = objectBox(o);
    const home = spaceAt({ x: box.cx, y: box.cy });
    if (o.type === "table") {
      if (!home) continue;
      home.space.seats += tableSeatCount(o);
      home.space.furniture.push(o.id);
      continue;
    }
    // Theatre seating counts chair by chair, so a block standing across a closed partition counts in
    // both rooms and the rooms add up to the total. Chairs in no room (in the wall gap) go with the
    // block's middle, or failing that with the nearest room any of its chairs are in.
    const rad = ((o.rotation ?? 0) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const counts = new Map<(typeof spaces)[number], number>();
    let loose = 0;
    for (const seat of seatingSeats(o)) {
      const at = spaceAt({ x: o.x + seat.x * cos - seat.y * sin, y: o.y + seat.x * sin + seat.y * cos });
      if (at) counts.set(at, (counts.get(at) ?? 0) + 1);
      else loose += 1;
    }
    const fallback = home ?? [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (loose && fallback) counts.set(fallback, (counts.get(fallback) ?? 0) + loose);
    for (const [at, n] of counts) {
      at.space.seats += n;
      at.space.furniture.push(o.id);
    }
  }
  return spaces.map((s) => s.space);
}

/**
 * The space a room is part of when an open partition joins it to others, as one room to fill: the
 * joined outline, with every member room's doors, windows and openings on it. Null for a room on its own
 * (or rooms whose outlines don't join cleanly).
 */
export function joinedSpaceRoom(
  objects: FloorplanCanvasObject[],
  roomId: string,
  unitsPerMetre: number | null | undefined
): { room: FloorplanRoomObject; memberIds: string[]; name: string } | null {
  const space = roomSpaces(objects, unitsPerMetre).find((s) => s.rooms.some((r) => r.id === roomId));
  if (!space?.joined) return null;
  const base = roomFromWorldPoints(space.outline, { id: roomId, name: space.name });
  const walls = roomWalls(base);
  const openings = space.rooms.flatMap((r) =>
    roomOpenings(r)
      .filter((g) => !isPartitionKind(g.opening))
      .map((g) => {
        const near = nearestWall(walls, g.centre);
        return { ...g.opening, wall: near.wall, offset: near.offset };
      })
  );
  return { room: { ...base, openings }, memberIds: space.rooms.map((r) => r.id), name: space.name };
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
          .filter((g) => g.opening.exit && g.opening.kind !== "window" && !isPartitionKind(g.opening))
          .filter((g) => {
            const to = destinations.get(linkKey(o.id, g.opening.id));
            return !to || to.context;
          })
          .map((g) => ({ room: o, g }))
      : []
  );
}
