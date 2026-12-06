/**
 * The venue map: each room template placed on one of the venue's floors, so rooms that adjoin line up when
 * they're brought into a plan together. Positions are stored in metres per room
 * (`VenueRoomFloorplan.mapPosition`); the map editor works at the template scale.
 *
 * Arranging the map snaps facing walls together with the venue's wall thickness between them, then lines
 * corners up along the wall, so rooms drawn to their inside dimensions sit where they really are.
 */
import { roomWalls, type WallFrame } from "@/lib/floorplans/openings";
import { roomLocalBounds, roomWorldPoints, type Point } from "@/lib/floorplans/room";
import { ROOM_TEMPLATE_UNITS_PER_METRE, objectsFromTemplate } from "@/lib/floorplans/roomTemplates";
import type {
  FloorplanCanvasObject,
  FloorplanRoomObject,
  FloorplanRoomTemplate,
  FloorplanVenue,
  Venue,
  VenueFloor,
  VenueFloorplan,
  VenueMapPosition,
  VenueRoom
} from "@/types";

export const DEFAULT_WALL_THICKNESS_M = 0.3;
const UPM = ROOM_TEMPLATE_UNITS_PER_METRE;

/** The venue's floors and wall thickness, or a single ground floor for a venue whose map hasn't been saved. */
export function venueMapSettings(venue: Venue): VenueFloorplan {
  if (venue.floorplan?.floors.length) return venue.floorplan;
  return { wallThicknessM: DEFAULT_WALL_THICKNESS_M, floors: [{ id: crypto.randomUUID(), name: "Ground floor" }] };
}

/** Where each room with a floor plan sits, in template units, keyed by room id. Rooms on a floor that's gone are left out. */
export type MapPlacements = Record<string, { floorId: string; x: number; y: number }>;

export function placementsOf(venue: Venue, floors: VenueFloor[]): MapPlacements {
  const known = new Set(floors.map((f) => f.id));
  const out: MapPlacements = {};
  for (const room of venue.rooms) {
    const pos = room.floorplan?.mapPosition;
    if (pos && known.has(pos.floorId)) out[room.id] = { floorId: pos.floorId, x: pos.x * UPM, y: pos.y * UPM };
  }
  return out;
}

const mm = (v: number) => Math.round(v * 1000) / 1000;

/** Placements back to metres for saving; every room with a floor plan is listed, null when it's off the map. */
export function positionsForSave(venue: Venue, placements: MapPlacements): Record<string, VenueMapPosition | null> {
  const out: Record<string, VenueMapPosition | null> = {};
  for (const room of venue.rooms) {
    if (!room.floorplan) continue;
    const p = placements[room.id];
    out[room.id] = p ? { floorId: p.floorId, x: mm(p.x / UPM), y: mm(p.y / UPM) } : null;
  }
  return out;
}

/** A fixture's id on the map: its room's id plus its own, so two rooms' fixtures never clash. */
export function mapFixtureId(roomId: string, fixtureId: string): string {
  return `${roomId}~${fixtureId}`;
}

/**
 * The rooms on one floor, and their fixtures, as canvas objects. Each room takes its venue room's id
 * (so the canvas selection is a list of room ids); fixtures carry `roomId` and move with their room.
 */
export function floorObjects(venue: Venue, placements: MapPlacements, floorId: string): FloorplanCanvasObject[] {
  const rooms: FloorplanCanvasObject[] = [];
  const fixtures: FloorplanCanvasObject[] = [];
  for (const vr of venue.rooms) {
    const p = placements[vr.id];
    const plan = vr.floorplan;
    if (!plan || !p || p.floorId !== floorId) continue;
    const dx = p.x - plan.room.x;
    const dy = p.y - plan.room.y;
    rooms.push({ ...plan.room, id: vr.id, name: vr.name, x: p.x, y: p.y, locked: false, source: undefined });
    for (const f of plan.fixtures) {
      fixtures.push({ ...f, id: mapFixtureId(vr.id, f.id), x: f.x + dx, y: f.y + dy, roomId: vr.id } as FloorplanCanvasObject);
    }
  }
  return [...rooms, ...fixtures];
}

/** Rooms with a floor plan that aren't on any floor yet, in the venue's order. */
export function roomsOffMap(venue: Venue, placements: MapPlacements): VenueRoom[] {
  return venue.rooms.filter((r) => r.floorplan && !placements[r.id]);
}

/** Where to put a room being added to a floor: to the right of what's there, tops lined up, or at `fallback` on an empty floor. */
export function placeBeside(room: FloorplanRoomObject, onFloor: FloorplanRoomObject[], fallback: Point): Point {
  const local = roomLocalBounds(room);
  if (!onFloor.length) return { x: fallback.x - (local.minX + local.maxX) / 2, y: fallback.y - (local.minY + local.maxY) / 2 };
  let maxX = -Infinity;
  let minY = Infinity;
  for (const r of onFloor) {
    for (const q of roomWorldPoints(r)) {
      maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y);
    }
  }
  return { x: maxX + 2 * UPM - local.minX, y: minY - local.minY };
}

/* ---------- snapping ---------- */

export interface MapSnapGuide {
  a: Point;
  b: Point;
}

export interface MapSnap {
  dx: number;
  dy: number;
  guides: MapSnapGuide[];
  /** What it snapped to, for a status line ("Atrium: 0.3 m gap"), or null if nothing. */
  label: string | null;
}

const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const add = (a: Point, b: Point, k = 1): Point => ({ x: a.x + b.x * k, y: a.y + b.y * k });

interface WallSnap {
  /** Signed distance to move along `dir` to leave exactly the gap. */
  move: number;
  /** Unit direction: away from the other room, across its wall. */
  dir: Point;
  /** The other wall's stretch that the moving wall overlaps, after the move. */
  guide: MapSnapGuide;
  other: FloorplanRoomObject;
}

/** Walls of `moving` (already offset by `off`) that face a wall of another room, with what it takes to leave `gap` between them. */
function wallSnaps(moving: FloorplanRoomObject[], others: FloorplanRoomObject[], off: Point, gap: number, threshold: number): WallSnap[] {
  const out: WallSnap[] = [];
  const otherWalls = others.map((o) => ({ room: o, walls: roomWalls(o) }));
  for (const m of moving) {
    for (const w of roomWalls(m)) {
      const a = add(w.a, off);
      const b = add(w.b, off);
      for (const { room, walls } of otherWalls) {
        for (const o of walls) {
          const snap = facingSnap({ a, b, nx: w.nx, ny: w.ny }, o, gap, threshold);
          if (snap) out.push({ ...snap, other: room });
        }
      }
    }
  }
  return out;
}

function facingSnap(
  w: { a: Point; b: Point; nx: number; ny: number },
  o: WallFrame,
  gap: number,
  threshold: number
): Omit<WallSnap, "other"> | null {
  // Facing: parallel, with the rooms on opposite sides (inward normals point at each other).
  if (w.nx * o.nx + w.ny * o.ny > -0.999) return null;
  if (o.len < 1e-6) return null;
  const out = { x: -o.nx, y: -o.ny };
  const u = { x: o.ux, y: o.uy };
  // How far the moving wall stands out from the other room's wall, measured away from that room.
  const dist = dot({ x: w.a.x - o.a.x, y: w.a.y - o.a.y }, out);
  const move = gap - dist;
  if (Math.abs(move) > threshold) return null;
  // They must overlap along the wall, not just line up end to end.
  const s1 = dot({ x: w.a.x - o.a.x, y: w.a.y - o.a.y }, u);
  const s2 = dot({ x: w.b.x - o.a.x, y: w.b.y - o.a.y }, u);
  const from = Math.max(0, Math.min(s1, s2));
  const to = Math.min(o.len, Math.max(s1, s2));
  if (to - from < threshold * 0.5) return null;
  return { move, dir: out, guide: { a: add(o.a, u, from), b: add(o.a, u, to) } };
}

/**
 * Snap rooms being dragged by (dx, dy). First a wall of a moving room that faces another room's wall, to
 * leave `gap` between them; then a second facing wall at an angle to it (into a corner), or failing that a
 * corner lined up with another room's corner along the wall. With no wall to snap to, corners line up
 * across and down the floor. `threshold` is in plan units.
 */
export function snapRoomMove(
  moving: FloorplanRoomObject[],
  others: FloorplanRoomObject[],
  dx: number,
  dy: number,
  gap: number,
  threshold: number,
  roomName: (room: FloorplanRoomObject) => string
): MapSnap {
  if (!moving.length || !others.length) return { dx, dy, guides: [], label: null };
  let off = { x: dx, y: dy };
  const guides: MapSnapGuide[] = [];
  const gapText = `${Math.round((gap / UPM) * 100) / 100} m gap`;

  const first = wallSnaps(moving, others, off, gap, threshold).sort((a, b) => Math.abs(a.move) - Math.abs(b.move))[0];
  if (first) {
    off = add(off, first.dir, first.move);
    guides.push(first.guide);
    const slide = { x: -first.dir.y, y: first.dir.x };
    // A second wall at an angle to the first: slide along the first wall until it's right too.
    const second = wallSnaps(moving, others, off, gap, threshold * 1.5)
      .filter((s) => Math.abs(dot(s.dir, first.dir)) < 0.9)
      .map((s) => ({ s, along: s.move / dot(slide, s.dir) }))
      .filter(({ along }) => Number.isFinite(along) && Math.abs(along) <= threshold * 1.5)
      .sort((a, b) => Math.abs(a.along) - Math.abs(b.along))[0];
    if (second) {
      off = add(off, slide, second.along);
      guides.push(second.s.guide);
      const names = [...new Set([roomName(first.other), roomName(second.s.other)])].join(" and ");
      return { dx: off.x, dy: off.y, guides, label: `${names}: ${gapText}` };
    }
    // Otherwise line a corner up with another room's corner along the wall.
    const line = alignCorners(moving, others, off, [slide], threshold);
    off = line.off;
    guides.push(...line.guides);
    return { dx: off.x, dy: off.y, guides, label: `${roomName(first.other)}: ${gapText}${line.guides.length ? ", ends lined up" : ""}` };
  }

  const line = alignCorners(moving, others, off, [{ x: 1, y: 0 }, { x: 0, y: 1 }], threshold);
  return { dx: line.off.x, dy: line.off.y, guides: line.guides, label: line.guides.length ? "Lined up" : null };
}

/** For each direction, the smallest move along it that puts a moving corner level with another room's corner. */
function alignCorners(
  moving: FloorplanRoomObject[],
  others: FloorplanRoomObject[],
  off: Point,
  dirs: Point[],
  threshold: number
): { off: Point; guides: MapSnapGuide[] } {
  const mine = moving.flatMap((r) => roomWorldPoints(r));
  const theirs = others.flatMap((r) => roomWorldPoints(r));
  const pairs: Array<{ m0: Point; o: Point }> = [];
  let next = off;
  for (const d of dirs) {
    let best: { diff: number; m0: Point; o: Point } | null = null;
    for (const m0 of mine) {
      const m = add(m0, off);
      for (const o of theirs) {
        const diff = dot({ x: o.x - m.x, y: o.y - m.y }, d);
        if (Math.abs(diff) <= threshold && (!best || Math.abs(diff) < Math.abs(best.diff))) best = { diff, m0, o };
      }
    }
    if (best) {
      next = add(next, d, best.diff);
      pairs.push({ m0: best.m0, o: best.o });
    }
  }
  // Each guide runs from the moved corner to the corner it's level with.
  return { off: next, guides: pairs.map(({ m0, o }) => ({ a: add(m0, next), b: o })) };
}

/* ---------- bringing rooms into a plan ---------- */

/** Space left between a floor's rooms and the next floor's on a plan (metres): clearly apart, even printed. */
const FLOOR_GAP_M = 8;

/** A room picked in the Add rooms dialog: part of the plan, or context (drawn faded, not counted). */
export interface RoomPick {
  template: FloorplanRoomTemplate;
  context: boolean;
}

/**
 * A room already on the plan that came from this venue floor's map and is in a group: new rooms from the
 * same floor line up with it and join its group.
 */
function groupAnchor(venue: FloorplanVenue, floorId: string, existing: FloorplanCanvasObject[]) {
  for (const o of existing) {
    // By the room's own id: its venue may have been merged into this one since it was added.
    if (o.type !== "room" || !o.group || !o.source) continue;
    const t = venue.rooms.find((r) => r.id === o.source?.templateId);
    if (t?.mapPosition?.floorId === floorId) return { room: o, position: t.mapPosition };
  }
  return null;
}

/**
 * The rooms (and their fixtures) to add to a plan from one venue. Rooms on the venue map come in lined up
 * as they are on the map: beside the plan's rooms from the same floor if it has any (joining their group).
 * A floor the plan doesn't have yet comes in well to the right of the rooms already on it (floors share the
 * same map coordinates, so lined up they'd land on top of each other), or centred on `centre` on an empty
 * plan. Rooms not on the map come in side by side, to the right of everything.
 */
export function roomsForPlan(
  venue: FloorplanVenue,
  picks: RoomPick[],
  existing: FloorplanCanvasObject[],
  unitsPerMetre: number,
  centre: Point,
  grid: number
): { rooms: FloorplanRoomObject[]; fixtures: FloorplanCanvasObject[] } {
  const k = unitsPerMetre / UPM;
  const snap = (v: number) => (grid > 0 ? Math.round(v / grid) * grid : v);
  const rooms: FloorplanRoomObject[] = [];
  const fixtures: FloorplanCanvasObject[] = [];
  /** The rooms on the plan, and those added so far: what new rooms keep clear of. */
  const occupied = () => {
    const pts = [...existing.filter((o): o is FloorplanRoomObject => o.type === "room"), ...rooms].flatMap((r) => roomWorldPoints(r));
    if (!pts.length) return null;
    return { maxX: Math.max(...pts.map((q) => q.x)), minY: Math.min(...pts.map((q) => q.y)) };
  };
  const add = (pick: RoomPick, origin: Point, group?: string) => {
    const made = objectsFromTemplate(venue, pick.template, unitsPerMetre, origin);
    rooms.push({ ...made.room, ...(group ? { group } : {}), ...(pick.context ? { context: true } : {}) });
    fixtures.push(...made.fixtures);
  };

  // Rooms on the map, a floor at a time (the dialog offers one floor, but nothing depends on that).
  const byFloor = new Map<string, RoomPick[]>();
  for (const p of picks) {
    const floorId = p.template.mapPosition?.floorId;
    if (floorId) byFloor.set(floorId, [...(byFloor.get(floorId) ?? []), p]);
  }
  for (const [floorId, list] of byFloor) {
    const anchor = groupAnchor(venue, floorId, existing);
    if (anchor) {
      for (const p of list) {
        const pos = p.template.mapPosition!;
        add(p, { x: anchor.room.x + (pos.x - anchor.position.x) * unitsPerMetre, y: anchor.room.y + (pos.y - anchor.position.y) * unitsPerMetre }, anchor.room.group);
      }
      continue;
    }
    // Centre the rooms, as laid out on the map, on the view; the shift snaps to the grid as a whole.
    const at = (p: RoomPick) => ({ x: p.template.mapPosition!.x * unitsPerMetre, y: p.template.mapPosition!.y * unitsPerMetre });
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of list) {
      const b = roomLocalBounds(p.template.room);
      const o = at(p);
      minX = Math.min(minX, o.x + (b.minX) * k);
      maxX = Math.max(maxX, o.x + (b.maxX) * k);
      minY = Math.min(minY, o.y + (b.minY) * k);
      maxY = Math.max(maxY, o.y + (b.maxY) * k);
    }
    const taken = occupied();
    const shift = taken
      ? { x: snap(taken.maxX + FLOOR_GAP_M * unitsPerMetre - minX), y: snap(taken.minY - minY) }
      : { x: snap(centre.x - (minX + maxX) / 2), y: snap(centre.y - (minY + maxY) / 2) };
    const group = crypto.randomUUID();
    for (const p of list) {
      const o = at(p);
      add(p, { x: o.x + shift.x, y: o.y + shift.y }, group);
    }
  }

  // Rooms not on the map: one beside another, right of the plan's rooms.
  const taken = occupied();
  let cursor: Point | null = taken ? { x: taken.maxX + 2 * unitsPerMetre, y: taken.minY } : null;
  for (const p of picks.filter((x) => !x.template.mapPosition)) {
    const b = roomLocalBounds(p.template.room);
    const w = (b.maxX - b.minX) * k;
    const h = (b.maxY - b.minY) * k;
    const topLeft: Point = cursor ?? { x: centre.x - w / 2, y: centre.y - h / 2 };
    add(p, { x: snap(topLeft.x - (b.minX) * k), y: snap(topLeft.y - (b.minY) * k) });
    cursor = { x: topLeft.x + w + 2 * unitsPerMetre, y: topLeft.y };
  }
  return { rooms, fixtures };
}

/** The rooms of a plan's group other than `room`, or none when it isn't in a group. */
export function groupMates(room: FloorplanRoomObject, objects: FloorplanCanvasObject[]): FloorplanRoomObject[] {
  if (!room.group) return [];
  return objects.filter((o): o is FloorplanRoomObject => o.type === "room" && o.group === room.group && o.id !== room.id);
}

/**
 * Saving a plan's room back to its template moves the template's origin to the room's (when its left or
 * top wall moved, say). Where the plan shows where the room sits on the venue map, because it is in a group
 * with another room from the same map floor, this is how far its map position should move so it stays put.
 * Nothing when the room isn't on the map, has no mate to measure from, or hasn't moved.
 */
export function planMapShift(
  room: FloorplanRoomObject,
  template: FloorplanRoomTemplate,
  venue: FloorplanVenue,
  objects: FloorplanCanvasObject[],
  unitsPerMetre: number
): { mapShift: { x: number; y: number } } | Record<string, never> {
  const at = template.mapPosition;
  if (!at) return {};
  for (const mate of groupMates(room, objects)) {
    if (!mate.source || mate.source.templateId === template.id) continue;
    const pos = venue.rooms.find((r) => r.id === mate.source?.templateId)?.mapPosition;
    if (pos?.floorId !== at.floorId) continue;
    const x = pos.x + (room.x - mate.x) / unitsPerMetre - at.x;
    const y = pos.y + (room.y - mate.y) / unitsPerMetre - at.y;
    if (Math.abs(x) < 0.001 && Math.abs(y) < 0.001) return {};
    return { mapShift: { x, y } };
  }
  return {};
}

/**
 * The outside faces of rooms' walls, `gap` (the wall thickness) out from their inside lines: where a new
 * room's inside walls go to stand against them. A face's ends line up with the room's inside corners, so
 * a room drawn alongside lines up with it (as rooms in a row do).
 */
function wallFaces(rooms: FloorplanRoomObject[], gap: number) {
  const corners: Point[] = [];
  const edges: Array<{ a: Point; b: Point }> = [];
  for (const room of rooms) {
    for (const w of roomWalls(room)) {
      if (w.len <= 0) continue;
      const a = { x: w.a.x - w.nx * gap, y: w.a.y - w.ny * gap };
      const b = { x: w.b.x - w.nx * gap, y: w.b.y - w.ny * gap };
      edges.push({ a, b });
      corners.push(a, b);
    }
  }
  return { corners, edges };
}

/**
 * Where a corner of a room being drawn on the map goes for the pointer at `p`: onto the end of a nearby
 * wall's outside face, else onto the outside face itself (anywhere along its line), so the new
 * room stands the wall thickness away; along a face, in `step`s from the face's corner. Null when no wall
 * is within `radius`.
 */
export function snapToWallFaces(p: Point, rooms: FloorplanRoomObject[], gap: number, radius: number, step = 0): Point | null {
  const { corners, edges } = wallFaces(rooms, gap);
  let best: Point | null = null;
  let bd = radius;
  for (const c of corners) {
    const d = Math.hypot(c.x - p.x, c.y - p.y);
    if (d < bd) {
      bd = d;
      best = c;
    }
  }
  if (best) return best;
  bd = radius * 0.8;
  for (const { a, b } of edges) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (!len2) continue;
    const len = Math.sqrt(len2);
    const along = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len;
    const t = (step > 0 ? Math.round(along / step) * step : along) / len;
    // Along the face, or a little past its ends (a room drawn on beyond the wall's end).
    const reach = radius / len;
    if (t < -reach || t > 1 + reach) continue;
    const q = { x: a.x + t * dx, y: a.y + t * dy };
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d < bd) {
      bd = d;
      best = q;
    }
  }
  return best;
}
