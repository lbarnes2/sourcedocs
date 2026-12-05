/**
 * Rooms from MazeMap as venue rooms with floor plans: each outline goes from longitude and latitude to
 * metres, turned so the building's walls run square to the grid, tidied, and placed on the venue map
 * where it is in the building, so rooms that adjoin in real life adjoin on the map.
 *
 * MazeMap outlines are good enough to see whether furniture roughly fits, not to measure from: rooms
 * come in without doors or windows, and walls are where MazeMap drew them.
 */
import type { MazemapRoom } from "@/lib/mazemap/client";
import { cleanCorners, polygonArea, roomFromWorldPoints, type Point } from "@/lib/floorplans/room";
import { ROOM_TEMPLATE_UNITS_PER_METRE } from "@/lib/floorplans/roomTemplates";
import { DEFAULT_WALL_THICKNESS_M } from "@/lib/floorplans/venueMap";
import type { Venue, VenueFloor, VenueMazemapAnchor, VenueRoom } from "@/types";

const UPM = ROOM_TEMPLATE_UNITS_PER_METRE;
const EARTH_RADIUS_M = 6_378_137;
/** Corners closer than this to the line between their neighbours go (MazeMap traces curves with many). */
const SIMPLIFY_M = 0.1;
/** Rooms smaller than this (cupboards, risers) aren't worth a floor plan. */
export const MIN_ROOM_AREA_M2 = 1;
/** Gap left between rooms already on the map and the first rooms brought in from MazeMap. */
const GAP_M = 3;
export const MAX_VENUE_ROOMS = 200;

const round = (v: number, places = 3) => Math.round(v * 10 ** places) / 10 ** places;

/* ---------- geometry ---------- */

/** Metres east (x) and south (y) of `origin`: flat enough over a campus. */
export function projectFrom(origin: { lon: number; lat: number }) {
  const k = Math.cos((origin.lat * Math.PI) / 180);
  return ([lon, lat]: [number, number]): Point => ({
    x: (((lon - origin.lon) * Math.PI) / 180) * EARTH_RADIUS_M * k,
    y: -(((lat - origin.lat) * Math.PI) / 180) * EARTH_RADIUS_M
  });
}

export function turn(p: Point, degrees: number): Point {
  const a = (degrees * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

/**
 * The turn (degrees, -45 to 45) that brings most wall length square to the grid. Walls a quarter turn
 * apart count as the same direction, weighted by length.
 */
export function squaringAngle(rings: Point[][]): number {
  let c = 0;
  let s = 0;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const theta = Math.atan2(b.y - a.y, b.x - a.x);
      c += len * Math.cos(4 * theta);
      s += len * Math.sin(4 * theta);
    }
  }
  if (Math.hypot(c, s) < 1e-9) return 0;
  const wall = Math.atan2(s, c) / 4;
  return round((-wall * 180) / Math.PI, 4);
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function simplifyOpen(points: Point[], tolerance: number): Point[] {
  if (points.length < 3) return points;
  let worst = 0;
  let at = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const d = distanceToSegment(points[i], points[0], points[points.length - 1]);
    if (d > worst) {
      worst = d;
      at = i;
    }
  }
  if (worst <= tolerance) return [points[0], points[points.length - 1]];
  const left = simplifyOpen(points.slice(0, at + 1), tolerance);
  const right = simplifyOpen(points.slice(at), tolerance);
  return [...left.slice(0, -1), ...right];
}

/** Drop corners that are only there to trace a curve or a slight kink (Douglas–Peucker on a closed outline). */
export function simplifyRing(ring: Point[], tolerance = SIMPLIFY_M): Point[] {
  const pts = ring.length > 1 && ring[0].x === ring[ring.length - 1].x && ring[0].y === ring[ring.length - 1].y ? ring.slice(0, -1) : ring;
  if (pts.length <= 4) return pts;
  // Split at the corner furthest from the first, so the two halves are open lines.
  let far = 1;
  for (let i = 1; i < pts.length; i += 1) {
    if (Math.hypot(pts[i].x - pts[0].x, pts[i].y - pts[0].y) > Math.hypot(pts[far].x - pts[0].x, pts[far].y - pts[0].y)) far = i;
  }
  const a = simplifyOpen(pts.slice(0, far + 1), tolerance);
  const b = simplifyOpen([...pts.slice(far), pts[0]], tolerance);
  const out = [...a.slice(0, -1), ...b.slice(0, -1)];
  return out.length >= 3 ? out : pts;
}

/** Walls within this of square to the grid are made square (MazeMap outlines are hand-traced). */
const SQUARE_DEGREES = 2;

/**
 * Make walls that run almost along the grid run exactly along it: both ends of a nearly level wall take
 * their average height, and likewise across for a nearly upright one.
 */
export function squareUp(ring: Point[], degrees = SQUARE_DEGREES): Point[] {
  const pts = ring.map((p) => ({ ...p }));
  const slope = Math.tan((degrees * Math.PI) / 180);
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = Math.abs(b.x - a.x);
    const dy = Math.abs(b.y - a.y);
    if (dx > 0 && dy > 0 && dy <= dx * slope) {
      const y = (a.y + b.y) / 2;
      a.y = y;
      b.y = y;
    } else if (dx > 0 && dy > 0 && dx <= dy * slope) {
      const x = (a.x + b.x) / 2;
      a.x = x;
      b.x = x;
    }
  }
  return pts;
}

/* ---------- names and floors ---------- */

const FLOOR_WORDS: Record<string, string> = {
  G: "Ground floor",
  GF: "Ground floor",
  LG: "Lower ground floor",
  UG: "Upper ground floor",
  B: "Basement",
  M: "Mezzanine"
};

/** Floors by number, named as the venue map's Add floor names them. */
const ORDINALS = ["Ground", "First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth", "Ninth", "Tenth"];

/** MazeMap's short floor names ("1", "G", "LG") as floor names for the venue map: "1" is "First floor". */
export function floorLabel(floorName: string): string {
  const name = floorName.trim();
  const word = FLOOR_WORDS[name.toUpperCase()];
  if (word) return word;
  if (/^\d+$/.test(name) && Number(name) < ORDINALS.length) return `${ORDINALS[Number(name)]} floor`;
  if (/^-?\d+[A-Za-z]*$/.test(name)) return `Floor ${name}`;
  return name || "Unnamed floor";
}

/** Which storey a floor name means (0 ground, 1 first, -1 basement…), or null when it doesn't say. */
export function floorLevel(name: string): number | null {
  const n = name.trim().toLowerCase().replace(/\s+/g, " ");
  const number = /^(?:floor |level )?(-?\d+)$/.exec(n);
  if (number) return Number(number[1]);
  const ordinal = /^(\w+) floor$/.exec(n);
  const at = ordinal ? ORDINALS.findIndex((o) => o.toLowerCase() === ordinal[1]) : -1;
  if (at >= 0) return at;
  if (n === "g" || n === "gf" || n === "ground") return 0;
  if (n === "basement" || n === "b") return -1;
  if (n === "lower ground floor" || n === "lower ground" || n === "lg") return -0.5;
  if (n === "upper ground floor" || n === "upper ground" || n === "ug" || n === "mezzanine" || n === "m") return 0.5;
  return null;
}

/** Floor names that mean the same storey ("Floor 1", "1", "First floor") match. */
function floorKey(name: string): string {
  const level = floorLevel(name);
  return level == null ? name.trim().toLowerCase() : `#${level}`;
}

/* ---------- into a venue ---------- */

export interface MazemapImportResult {
  venue: Venue;
  /** `existing`: the floor plan went into a room the venue already had (same name, no floor plan yet). */
  added: Array<{ id: string; name: string; floorId: string; existing?: boolean }>;
  /** Already in the venue (by MazeMap room), so left alone. */
  skipped: number;
  /** Too small or not a proper outline. */
  unusable: string[];
}

/** The MazeMap rooms a venue room stands for: the one it came from, and any combined into it. */
export function mazemapIdsOf(room: VenueRoom): number[] {
  const fp = room.floorplan;
  if (!fp) return [];
  return [...(fp.mazemapPoiId != null ? [fp.mazemapPoiId] : []), ...(fp.mazemapAlsoPoiIds ?? [])];
}

/** Rooms waiting for a floor plan, by name: a MazeMap room with the same name goes into one of these. */
export function roomsWaitingForPlans(venue: Venue): Map<string, VenueRoom> {
  return new Map(venue.rooms.filter((r) => !r.floorplan).map((r) => [r.name.trim().toLowerCase(), r]));
}

/** Where the rooms already on the venue map end on the right, in metres; null when none are placed. */
function rightEdge(venue: Venue): number | null {
  let edge: number | null = null;
  for (const room of venue.rooms) {
    const fp = room.floorplan;
    if (!fp?.mapPosition) continue;
    const width = Math.max(0, ...fp.room.points.map((p) => p.x)) / UPM;
    edge = Math.max(edge ?? -Infinity, fp.mapPosition.x + width);
  }
  return edge;
}

/**
 * Add MazeMap rooms to a venue, each with a floor plan placed on the venue map. Floors are matched by
 * name or added. The first import sets how MazeMap lines up with the map; later ones reuse it, so
 * rooms brought in at different times still line up. Rooms already brought in are skipped.
 */
export function withMazemapRooms(
  venue: Venue,
  rooms: MazemapRoom[],
  /** Every room in the buildings these come from: the turn that squares the building up is worked out from all of them. */
  building: MazemapRoom[] = rooms,
  now = new Date().toISOString()
): MazemapImportResult {
  const have = new Set(venue.rooms.flatMap(mazemapIdsOf));
  const wanted = rooms.filter((r) => !have.has(r.poiId));
  const skipped = rooms.length - wanted.length;
  if (!wanted.length) return { venue, added: [], skipped, unusable: [] };

  const origin = venue.floorplan?.mazemap ?? { lon: wanted[0].outline[0][0], lat: wanted[0].outline[0][1] };
  const project = projectFrom(origin);
  const angle = venue.floorplan?.mazemap?.angle ?? squaringAngle(building.map((r) => simplifyRing(r.outline.map(project))));
  /** A MazeMap room's outline in metres, turned square to the grid and tidied. */
  const ringOf = (r: MazemapRoom) => cleanCorners(squareUp(simplifyRing(r.outline.map(project)).map((p) => turn(p, angle))));
  const turned = wanted.map((room) => ({ room, ring: ringOf(room) }));

  const usable = turned.filter((t) => t.ring.length >= 3 && Math.abs(polygonArea(t.ring)) >= MIN_ROOM_AREA_M2);
  const unusable = turned.filter((t) => !usable.includes(t)).map((t) => t.room.name);
  if (!usable.length) return { venue, added: [], skipped, unusable };
  // A room with the same name and no floor plan yet (one set up for its sign pack, say) takes the outline.
  const waiting = roomsWaitingForPlans(venue);
  const into = new Map<number, VenueRoom>();
  for (const t of usable) {
    const match = waiting.get(t.room.name.trim().toLowerCase());
    if (!match) continue;
    into.set(t.room.poiId, match);
    waiting.delete(t.room.name.trim().toLowerCase());
  }
  const fresh = usable.length - into.size;
  if (venue.rooms.length + fresh > MAX_VENUE_ROOMS) {
    throw new Error(`A venue can have up to ${MAX_VENUE_ROOMS} rooms; this would make ${venue.rooms.length + fresh}. Pick fewer rooms.`);
  }

  let anchor: VenueMazemapAnchor;
  if (venue.floorplan?.mazemap) {
    anchor = venue.floorplan.mazemap;
  } else {
    // The first rooms in go to the right of anything already on the map, top-aligned with it.
    const minX = Math.min(...usable.flatMap((t) => t.ring.map((p) => p.x)));
    const minY = Math.min(...usable.flatMap((t) => t.ring.map((p) => p.y)));
    const edge = rightEdge(venue);
    anchor = { lon: origin.lon, lat: origin.lat, angle, x: round((edge == null ? 0 : edge + GAP_M) - minX), y: round(-minY) };
  }

  // Floors: matched by the storey their names mean ("Floor 1" is "First floor"), otherwise added in their
  // place among the venue's floors (lowest first), or on top when the names don't say which storey.
  const floors: VenueFloor[] = [...(venue.floorplan?.floors ?? [])];
  const floorIdByKey = new Map(floors.map((f) => [floorKey(f.name), f.id]));
  const newFloors = [...new Map(usable.map((t) => [floorLabel(t.room.floorName), t.room.z])).entries()].sort((a, b) => a[1] - b[1]);
  for (const [label] of newFloors) {
    if (floorIdByKey.has(floorKey(label))) continue;
    const floor = { id: crypto.randomUUID(), name: label };
    const level = floorLevel(label);
    const above = level == null ? -1 : floors.findIndex((f) => (floorLevel(f.name) ?? -Infinity) > level);
    if (above < 0) floors.push(floor);
    else floors.splice(above, 0, floor);
    floorIdByKey.set(floorKey(label), floor.id);
  }

  // Where the anchor puts a room's origin on the map, in metres.
  const toMap = (ring: Point[]) => ring.map((p) => ({ x: round((p.x + anchor.x) * UPM, 2), y: round((p.y + anchor.y) * UPM, 2) }));
  // Rooms from this building already on the map may have been moved since they came in (the whole
  // building dragged across, say): new rooms go where they'd be with them, not where the building first was.
  // Worked out per floor from where those rooms are against where they came in; the middle value, so a
  // room moved on its own doesn't pull the rest.
  const fromMazemap = new Map(building.map((r) => [r.poiId, r]));
  const moves: Array<{ floorId: string; x: number; y: number }> = [];
  for (const r of venue.rooms) {
    const fp = r.floorplan;
    // A combined room's outline isn't MazeMap's any more, so it can't say how far it moved.
    if (!fp?.mapPosition || fp.mazemapPoiId == null || fp.mazemapAlsoPoiIds?.length) continue;
    const source = fromMazemap.get(fp.mazemapPoiId);
    if (!source) continue;
    const ring = ringOf(source);
    if (ring.length < 3) continue;
    const was = roomFromWorldPoints(toMap(ring));
    moves.push({ floorId: fp.mapPosition.floorId, x: fp.mapPosition.x - was.x / UPM, y: fp.mapPosition.y - was.y / UPM });
  }
  const middle = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const m = sorted.length >> 1;
    return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
  };
  const movedBy = (floorId: string) => {
    const here = moves.filter((m) => m.floorId === floorId);
    const list = here.length ? here : moves;
    if (!list.length) return { x: 0, y: 0 };
    const x = middle(list.map((m) => m.x));
    const y = middle(list.map((m) => m.y));
    // Rounding, not a move.
    return Math.hypot(x, y) < 0.05 ? { x: 0, y: 0 } : { x, y };
  };

  const taken = new Set(venue.rooms.map((r) => r.name.trim().toLowerCase()));
  const uniqueName = (name: string, floor: string) => {
    const tries = [name, `${name} (${floor})`];
    for (let n = 2; n < 100; n += 1) tries.push(`${name} (${floor}) ${n}`);
    const pick = tries.find((t) => !taken.has(t.toLowerCase())) ?? `${name} ${crypto.randomUUID().slice(0, 6)}`;
    taken.add(pick.toLowerCase());
    return pick;
  };

  const added: MazemapImportResult["added"] = [];
  const filled = new Map<string, VenueRoom>();
  const newRooms: VenueRoom[] = [];
  for (const { room, ring } of usable) {
    const label = floorLabel(room.floorName);
    const existing = into.get(room.poiId);
    const name = existing ? existing.name : uniqueName(room.name, label);
    const floorId = floorIdByKey.get(floorKey(label))!;
    const shape = roomFromWorldPoints(toMap(ring), { name });
    const moved = movedBy(floorId);
    const id = existing?.id ?? crypto.randomUUID();
    added.push({ id, name, floorId, ...(existing ? { existing: true } : {}) });
    const from = [`From MazeMap: ${room.buildingName}, ${label}.`, room.capacity ? `MazeMap capacity: ${room.capacity}.` : ""]
      .filter(Boolean)
      .join(" ");
    const made: VenueRoom = {
      ...(existing ?? { fields: [] }),
      id,
      name,
      notes: existing?.notes?.trim() ? `${existing.notes.trim()}\n\n${from}` : from,
      floorplan: {
        version: 1,
        updatedAt: now,
        room: { ...shape, x: 0, y: 0 },
        fixtures: [],
        mapPosition: { floorId, x: round(shape.x / UPM + moved.x), y: round(shape.y / UPM + moved.y) },
        mazemapPoiId: room.poiId
      }
    };
    if (existing) filled.set(id, made);
    else newRooms.push(made);
  }

  return {
    venue: {
      ...venue,
      rooms: [...venue.rooms.map((r) => filled.get(r.id) ?? r), ...newRooms],
      floorplan: {
        wallThicknessM: venue.floorplan?.wallThicknessM ?? DEFAULT_WALL_THICKNESS_M,
        floors,
        mazemap: anchor
      }
    },
    added,
    skipped,
    unusable
  };
}
