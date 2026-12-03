/**
 * Plan measurements for the Plan panel: plain numbers (narrowest aisle, longest run of seats, exit
 * width…) with where they were measured, so the panel can point at them. Nothing here decides whether
 * a layout is acceptable; the user compares the numbers with their venue's rules and their own limits.
 */
import { objectBox, rotatePoint, tableSeatCount, type Point } from "@/lib/floorplans/geometry";
import {
  blockAisleWidth,
  longestRun,
  rowShape,
  seatingAisleStrips,
  seatingPositions,
  seatingAisles,
  seatingSeatCount,
  seatingWheelchairCount,
  seatingSeatwayStrip,
  seatway,
  type LocalBox
} from "@/lib/floorplans/seating";
import { openingPolygon } from "@/lib/floorplans/openings";
import { roomWorldPoints } from "@/lib/floorplans/room";
import { doorLinks, planExitOpenings, roomSpaces } from "@/lib/floorplans/spaces";
import { findStage } from "@/lib/floorplans/theatre";
import type { FloorplanCanvasObject, FloorplanLimits, FloorplanSeatingObject } from "@/types";

/** Where a measurement was taken: shapes to outline and/or a dimension line. */
export type Highlight = { polygons: Point[][]; line?: [Point, Point]; label?: string };

export type Measurement = {
  id: string;
  label: string;
  /** Formatted value, e.g. "1.20 m". */
  value: string;
  detail?: string;
  /** Past the user's own limit (shown amber; never a verdict). */
  past?: boolean;
  /** The limit compared against, formatted. */
  limit?: string;
  highlight?: Highlight;
  /** Objects the measurement is about (used to centre the view). */
  objectIds: string[];
};

/** Pairs of blocks further apart than this aren't reported as a gangway. */
const GANGWAY_RANGE_M = 6;

function boxPolygon(cx: number, cy: number, w: number, h: number, rotation: number): Point[] {
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1]
  ].map(([sx, sy]) => {
    const p = rotatePoint({ x: (sx * w) / 2, y: (sy * h) / 2 }, rotation);
    return { x: cx + p.x, y: cy + p.y };
  });
}

export function objectPolygon(obj: FloorplanCanvasObject): Point[] {
  if (obj.type === "room") return roomWorldPoints(obj);
  if (obj.type === "seating" && rowShape(obj) !== "straight") {
    // The chairs' outline, so gaps and distances follow the curve or the wings rather than a box around them.
    const chairs = seatingPositions(obj).filter((p) => p.state !== "removed");
    const hull = convexHull(
      chairs.flatMap((p) => blockLocalPolygon(obj, { cx: p.x, cy: p.y, w: obj.chairWidth, h: obj.chairDepth, angle: p.angle }))
    );
    if (hull.length >= 3) return hull;
  }
  const b = objectBox(obj);
  if (b.round && b.w === b.h) {
    // A 24-sided stand-in for a circle is close enough for distances.
    const r = b.w / 2;
    return Array.from({ length: 24 }, (_, i) => {
      const a = (i / 24) * Math.PI * 2;
      return { x: b.cx + r * Math.cos(a), y: b.cy + r * Math.sin(a) };
    });
  }
  return boxPolygon(b.cx, b.cy, b.w, b.h, b.rotation);
}

/** A box in a seating block's own frame, placed on the plan. */
function blockLocalPolygon(s: FloorplanSeatingObject, lb: LocalBox): Point[] {
  const rotation = s.rotation ?? 0;
  const c = rotatePoint({ x: lb.cx, y: lb.cy }, rotation);
  return boxPolygon(s.x + c.x, s.y + c.y, lb.w, lb.h, rotation + (lb.angle ?? 0));
}

/** Convex hull (monotone chain), for the outline of a curved or chevron block. */
function convexHull(points: Point[]): Point[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function closestOnSegment(p: Point, a: Point, b: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return { x: a.x + t * dx, y: a.y + t * dy };
}

function convexOverlap(a: Point[], b: Point[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i += 1) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      const axis = { x: -(q.y - p.y), y: q.x - p.x };
      const pa = a.map((v) => v.x * axis.x + v.y * axis.y);
      const pb = b.map((v) => v.x * axis.x + v.y * axis.y);
      if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return false;
    }
  }
  return true;
}

/** Shortest distance between two convex polygons, with the closest points (0 when they overlap). */
export function polygonDistance(a: Point[], b: Point[]): { d: number; from: Point; to: Point } {
  if (convexOverlap(a, b)) return { d: 0, from: a[0], to: a[0] };
  let best = { d: Infinity, from: a[0], to: b[0] };
  const test = (pts: Point[], poly: Point[], flip: boolean) => {
    for (const p of pts) {
      for (let i = 0; i < poly.length; i += 1) {
        const c = closestOnSegment(p, poly[i], poly[(i + 1) % poly.length]);
        const d = Math.hypot(p.x - c.x, p.y - c.y);
        if (d < best.d) best = flip ? { d, from: c, to: p } : { d, from: p, to: c };
      }
    }
  };
  test(a, b, false);
  test(b, a, true);
  return best;
}

export function buildMeasurements(
  objects: FloorplanCanvasObject[],
  unitsPerMetre: number | null,
  limits: FloorplanLimits | undefined
): Measurement[] {
  const upm = unitsPerMetre;
  const m = (units: number) => (upm ? units / upm : null);
  const fmt = (metres: number | null) => (metres == null ? "—" : `${metres.toFixed(2)} m`);
  const L = limits ?? {};
  const out: Measurement[] = [];
  const blocks = objects.filter((o): o is FloorplanSeatingObject => o.type === "seating");
  const nameOf = (s: FloorplanSeatingObject) => s.name?.trim() || "Seating block";

  // Capacity: every seat on the plan, at tables and in rows.
  const theatreSeats = blocks.reduce((sum, s) => sum + seatingSeatCount(s), 0);
  const tableSeats = objects.reduce((sum, o) => sum + (o.type === "table" ? tableSeatCount(o) : 0), 0);
  const capacity = theatreSeats + tableSeats;
  const wheelchair = blocks.reduce((sum, s) => sum + seatingWheelchairCount(s), 0);
  out.push({
    id: "capacity",
    label: "Seats",
    value: String(capacity),
    detail:
      [
        theatreSeats && tableSeats
          ? `${theatreSeats} in rows, ${tableSeats} at tables`
          : blocks.length
            ? `${blocks.length} block${blocks.length === 1 ? "" : "s"}`
            : "",
        wheelchair ? `plus ${wheelchair} wheelchair space${wheelchair === 1 ? "" : "s"}` : ""
      ]
        .filter(Boolean)
        .join(", ") || undefined,
    past: L.maxCapacity != null && capacity > L.maxCapacity,
    limit: L.maxCapacity != null ? `max ${L.maxCapacity}` : undefined,
    objectIds: []
  });

  if (blocks.length) {
    // Longest run of seats between aisles (or a block's ends).
    let run = { n: 0, block: blocks[0] };
    for (const s of blocks) {
      const n = longestRun(s);
      if (n > run.n) run = { n, block: s };
    }
    out.push({
      id: "longest-run",
      label: "Longest run of seats",
      value: String(run.n),
      detail: nameOf(run.block),
      past: L.maxSeatsBetweenAisles != null && run.n > L.maxSeatsBetweenAisles,
      limit: L.maxSeatsBetweenAisles != null ? `max ${L.maxSeatsBetweenAisles}` : undefined,
      highlight: { polygons: [objectPolygon(run.block)] },
      objectIds: [run.block.id]
    });

    let deepest = blocks[0];
    for (const s of blocks) if (s.rows > deepest.rows) deepest = s;
    out.push({
      id: "most-rows",
      label: "Most rows in a block",
      value: String(deepest.rows),
      detail: nameOf(deepest),
      highlight: { polygons: [objectPolygon(deepest)] },
      objectIds: [deepest.id]
    });

    // Smallest seatway.
    const multiRow = blocks.filter((s) => s.rows > 1);
    if (multiRow.length) {
      let tight = multiRow[0];
      for (const s of multiRow) if (seatway(s) < seatway(tight)) tight = s;
      const metres = m(seatway(tight));
      const strip = seatingSeatwayStrip(tight);
      out.push({
        id: "seatway",
        label: "Smallest seatway",
        value: fmt(metres),
        detail: nameOf(tight),
        past: metres != null && L.minSeatwayM != null && metres < L.minSeatwayM - 1e-6,
        limit: L.minSeatwayM != null ? `min ${L.minSeatwayM} m` : undefined,
        highlight: strip ? { polygons: [blockLocalPolygon(tight, strip)] } : undefined,
        objectIds: [tight.id]
      });
    }

    // Aisles inside blocks.
    const withAisles = blocks.filter((s) => seatingAisles(s).length);
    // Gangways between neighbouring blocks.
    let gap: { d: number; from: Point; to: Point; a: FloorplanSeatingObject; b: FloorplanSeatingObject } | null = null;
    const polys = blocks.map(objectPolygon);
    const range = (upm ?? 24) * GANGWAY_RANGE_M;
    for (let i = 0; i < blocks.length; i += 1) {
      for (let j = i + 1; j < blocks.length; j += 1) {
        const d = polygonDistance(polys[i], polys[j]);
        if (d.d <= 0 || d.d > range) continue;
        if (!gap || d.d < gap.d) gap = { ...d, a: blocks[i], b: blocks[j] };
      }
    }
    let aisle: { w: number; s: FloorplanSeatingObject } | null = null;
    for (const s of withAisles) {
      const w = blockAisleWidth(s);
      if (!aisle || w < aisle.w) aisle = { w, s };
    }
    if (aisle) {
      const metres = m(aisle.w);
      const strips = seatingAisleStrips(aisle.s);
      out.push({
        id: "aisle",
        label: "Narrowest aisle in a block",
        value: fmt(metres),
        detail: nameOf(aisle.s),
        past: metres != null && L.minAisleM != null && metres < L.minAisleM - 1e-6,
        limit: L.minAisleM != null ? `min ${L.minAisleM} m` : undefined,
        highlight: { polygons: strips.map((st) => blockLocalPolygon(aisle!.s, st)) },
        objectIds: [aisle.s.id]
      });
    }
    if (gap) {
      const metres = m(gap.d);
      out.push({
        id: "gangway",
        label: "Narrowest gap between blocks",
        value: fmt(metres),
        detail: `${nameOf(gap.a)} – ${nameOf(gap.b)}`,
        past: metres != null && L.minAisleM != null && metres < L.minAisleM - 1e-6,
        limit: L.minAisleM != null ? `min ${L.minAisleM} m` : undefined,
        highlight: { polygons: [polys[blocks.indexOf(gap.a)], polys[blocks.indexOf(gap.b)]], line: [gap.from, gap.to] },
        objectIds: [gap.a.id, gap.b.id]
      });
    }

    // Front row to the stage.
    const stage = findStage(objects);
    if (stage) {
      const sp = objectPolygon(stage);
      let near: { d: number; from: Point; to: Point; s: FloorplanSeatingObject } | null = null;
      blocks.forEach((s, i) => {
        const d = polygonDistance(sp, polys[i]);
        if (!near || d.d < near.d) near = { ...d, s };
      });
      if (near) {
        const n = near as { d: number; from: Point; to: Point; s: FloorplanSeatingObject };
        const metres = m(n.d);
        out.push({
          id: "front",
          label: "Front row to stage",
          value: fmt(metres),
          detail: nameOf(n.s),
          past: metres != null && L.minFrontDistanceM != null && metres < L.minFrontDistanceM - 1e-6,
          limit: L.minFrontDistanceM != null ? `min ${L.minFrontDistanceM} m` : undefined,
          highlight: { polygons: [sp], line: n.d > 0 ? [n.from, n.to] : undefined },
          objectIds: [n.s.id, stage.id]
        });
      }
    }
  }

  // Exits: doors and openings marked as exits (their width), and shapes marked as exits (their longer side).
  // Context rooms (and their fixtures) are there for orientation: their exits and floor don't count,
  // and nor do doors between two rooms that both count (they lead from one to the other, not out).
  const contextRooms = new Set(objects.filter((o) => o.type === "room" && o.context).map((o) => o.id));
  const exits = objects.filter((o) => o.type === "rect" && o.exit && !(o.roomId && contextRooms.has(o.roomId)));
  const exitDoors = planExitOpenings(objects, doorLinks(objects, upm));
  const exitCount = exits.length + exitDoors.length;
  if (exitCount || L.minExitWidthM != null) {
    const width =
      exits.reduce((sum, o) => sum + (o.type === "rect" ? Math.max(o.width, o.height) : 0), 0) +
      exitDoors.reduce((sum, e) => sum + e.g.width, 0);
    const metres = m(width);
    const depth = (upm ?? 24) * 0.4;
    out.push({
      id: "exits",
      label: "Exits",
      value: exitCount ? `${exitCount} · ${fmt(metres)}` : "None marked",
      detail: exitCount
        ? "Total width of the doors and shapes marked as exits (not doors between the plan's rooms)"
        : "Mark a door or shape as an exit in its settings",
      past: L.minExitWidthM != null && (metres ?? 0) < L.minExitWidthM - 1e-6,
      limit: L.minExitWidthM != null ? `min ${L.minExitWidthM} m` : undefined,
      highlight: exitCount
        ? { polygons: [...exits.map(objectPolygon), ...exitDoors.map((e) => openingPolygon(e.g, depth))] }
        : undefined,
      objectIds: Array.from(new Set([...exits.map((o) => o.id), ...exitDoors.map((e) => e.room.id)]))
    });
  }

  // Floor area per seat, from the rooms with seats in them (an empty atrium mustn't make it look roomier).
  const spaces = roomSpaces(objects, upm);
  const outlinesOf = (s: (typeof spaces)[number]) => (s.joined ? [s.outline] : s.rooms.map(objectPolygon));
  const seated = spaces.filter((s) => s.seats > 0);
  const counted = seated.length ? seated : spaces;
  if (counted.length && capacity && upm) {
    const area = counted.reduce((sum, s) => sum + s.area, 0) / (upm * upm);
    const left = spaces.length - counted.length;
    out.push({
      id: "area",
      label: "Floor area per seat",
      value: `${(area / capacity).toFixed(2)} m²`,
      detail: `${area.toFixed(0)} m² of room${counted.length === 1 && counted[0].rooms.length === 1 ? "" : "s"}${
        left ? `; ${left} space${left === 1 ? "" : "s"} without seats left out` : ""
      }`,
      highlight: { polygons: counted.flatMap(outlinesOf) },
      objectIds: counted.flatMap((s) => s.rooms.map((r) => r.id))
    });
  }

  // Space by space (a room, or rooms with an open partition between them), once there's more than one.
  if (spaces.length > 1) {
    spaces.forEach((s) => {
      const area = upm ? s.area / (upm * upm) : null;
      const parts = [
        area != null ? `${area.toFixed(0)} m²` : "",
        area != null && s.seats ? `${(area / s.seats).toFixed(2)} m² per seat` : "",
        s.exits ? `${s.exits} exit${s.exits === 1 ? "" : "s"}, ${fmt(m(s.exitWidth))}` : "no exits marked"
      ].filter(Boolean);
      out.push({
        id: `room-${s.rooms[0].id}`,
        label: s.name,
        value: `${s.seats} seat${s.seats === 1 ? "" : "s"}`,
        detail: parts.join(" · "),
        highlight: { polygons: outlinesOf(s) },
        objectIds: s.rooms.map((r) => r.id)
      });
    });
  }

  return out;
}
