/**
 * Combining rooms that are really one space (MazeMap often splits a hall or a foyer into parts) into a
 * single room with one outline. Made for rooms that adjoin: sharing walls, or a wall's thickness apart.
 *
 * The outline is worked out without a geometry library: corners that nearly meet are pulled together,
 * walls are split wherever another room's corner sits on them, and the walls the rooms share (which run
 * opposite ways round the two rooms) cancel out. What's left is the outside of the combined room.
 */
import { cleanCorners, normaliseRoom, type Point } from "@/lib/floorplans/room";
import { nearestWall, remapOpenings, roomWalls } from "@/lib/floorplans/openings";
import { ROOM_TEMPLATE_UNITS_PER_METRE } from "@/lib/floorplans/roomTemplates";
import { MAX_ORIGIN_MOVES } from "@/lib/floorplans/venueRooms";
import { combinePhotos, relinkDoors } from "@/lib/venues/merge";
import { packForRoom } from "@/lib/venues/roomName";
import type { FloorplanCanvasObject, FloorplanOpening, FloorplanRoomObject, Venue, VenueRoom } from "@/types";

const UPM = ROOM_TEMPLATE_UNITS_PER_METRE;
const round = (v: number, places = 3) => Math.round(v * 10 ** places) / 10 ** places;

export class CombineError extends Error {}

/* ---------- outline ---------- */

const signedArea = (poly: Point[]) => {
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
};

function project(p: Point, a: Point, b: Point): { q: Point; t: number; d: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  const q = { x: a.x + t * dx, y: a.y + t * dy };
  return { q, t, d: Math.hypot(p.x - q.x, p.y - q.y) };
}

/** Inside the outline, and not on (or within `eps` of) its walls. */
function strictlyInside(p: Point, poly: Point[], eps: number): boolean {
  if (poly.some((a, k) => project(p, a, poly[(k + 1) % poly.length]).d <= eps)) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * One outline round several adjoining outlines (all in the same units). `tolerance` is how far apart
 * walls can be and still count as shared: rooms drawn a wall's thickness apart close up.
 * Throws CombineError when they don't make one piece, or overlap.
 */
export function unionOutlines(outlines: Point[][], tolerance: number): Point[] {
  if (outlines.length < 2) throw new CombineError("Pick at least two rooms to combine.");
  // Same winding for all, so a wall two rooms share runs opposite ways round each.
  let polys = outlines.map((poly) => {
    const pts = cleanCorners(poly.map((p) => ({ ...p })));
    return signedArea(pts) < 0 ? pts.reverse() : pts;
  });

  // 1. Corners of different rooms that nearly meet become one corner.
  const anchors: Array<{ p: Point; owner: number }> = [];
  polys = polys.map((poly, owner) =>
    poly.map((p) => {
      const near = anchors.find((a) => a.owner !== owner && Math.hypot(a.p.x - p.x, a.p.y - p.y) <= tolerance);
      if (near) return { ...near.p };
      anchors.push({ p, owner });
      return p;
    })
  );

  // 2. A corner close to another room's wall moves onto it (closing the gap between facing walls).
  polys = polys.map((poly, i) =>
    poly.map((p) => {
      let best: { q: Point; d: number } | null = null;
      polys.forEach((other, j) => {
        if (j === i) return;
        other.forEach((a, k) => {
          const hit = project(p, a, other[(k + 1) % other.length]);
          if (hit.d > 1e-9 && hit.d <= tolerance && (!best || hit.d < best.d)) best = hit;
        });
      });
      return best ? { ...(best as { q: Point }).q } : p;
    })
  );

  // 3. Split every wall wherever a corner (of any room) sits on it, so shared stretches match exactly.
  const all = polys.flat();
  const eps = Math.max(1e-6, tolerance * 1e-3);
  polys = polys.map((poly) => {
    const out: Point[] = [];
    poly.forEach((a, k) => {
      const b = poly[(k + 1) % poly.length];
      out.push(a);
      const between = all
        .map((p) => ({ p, ...project(p, a, b) }))
        .filter((h) => h.d <= eps && h.t > 1e-6 && h.t < 1 - 1e-6)
        .sort((x, y) => x.t - y.t);
      for (const h of between) {
        const last = out[out.length - 1];
        if (Math.hypot(last.x - h.q.x, last.y - h.q.y) > eps) out.push(h.q);
      }
    });
    return out;
  });

  // 4. Walls two rooms share run opposite ways: they cancel. The rest is the outside.
  const key = (p: Point) => `${Math.round(p.x / eps)},${Math.round(p.y / eps)}`;
  const at = new Map<string, Point>();
  const edges: Array<{ from: string; to: string; used: boolean }> = [];
  for (const poly of polys) {
    poly.forEach((a, k) => {
      const b = poly[(k + 1) % poly.length];
      const ka = key(a);
      const kb = key(b);
      if (ka === kb) return;
      at.set(ka, at.get(ka) ?? a);
      at.set(kb, at.get(kb) ?? b);
      const reverse = edges.findIndex((e) => !e.used && e.from === kb && e.to === ka);
      if (reverse >= 0) edges[reverse].used = true;
      else edges.push({ from: ka, to: kb, used: false });
    });
  }
  const open = edges.filter((e) => !e.used);
  const shared = edges.length - open.length;
  if (!shared) {
    // Corners and wall midpoints of one room inside another mean they overlap.
    const probes = (poly: Point[]) => poly.flatMap((a, k) => {
      const b = poly[(k + 1) % poly.length];
      return [a, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }];
    });
    const inside = polys.some((poly, i) => polys.some((other, j) => j !== i && probes(poly).some((p) => strictlyInside(p, other, eps))));
    throw new CombineError(
      inside
        ? "These rooms overlap. Move them so they only touch along their walls, then combine them."
        : "These rooms don't share a wall. Combine rooms that are next to each other."
    );
  }

  // 5. Walk the remaining walls into loops. At a corner with a choice, take the sharpest turn outwards.
  const byStart = new Map<string, typeof open>();
  for (const e of open) byStart.set(e.from, [...(byStart.get(e.from) ?? []), e]);
  const loops: Point[][] = [];
  for (const first of open) {
    if (first.used) continue;
    const loop: Point[] = [];
    let edge: (typeof open)[number] | undefined = first;
    let guard = 0;
    while (edge && !edge.used && guard < open.length + 2) {
      guard += 1;
      edge.used = true;
      loop.push(at.get(edge.from)!);
      const from: Point = at.get(edge.from)!;
      const to: Point = at.get(edge.to)!;
      const heading = Math.atan2(to.y - from.y, to.x - from.x);
      const choices: typeof open = (byStart.get(edge.to) ?? []).filter((e) => !e.used);
      edge = choices
        .map((e) => {
          const next = at.get(e.to)!;
          let turn = Math.atan2(next.y - to.y, next.x - to.x) - heading;
          while (turn <= -Math.PI) turn += 2 * Math.PI;
          while (turn > Math.PI) turn -= 2 * Math.PI;
          return { e, turn };
        })
        .sort((x, y) => x.turn - y.turn)[0]?.e;
    }
    if (loop.length >= 3) loops.push(loop);
  }

  // Positive loops are outsides; negative ones are holes (a courtyard), which a room can't have: filled.
  const outsides = loops.filter((l) => signedArea(l) > tolerance * tolerance);
  if (outsides.length !== 1) throw new CombineError("These rooms don't make one space. Combine rooms that share a wall.");
  const outline = cleanCorners(outsides[0]);
  const total = polys.reduce((sum, p) => sum + Math.abs(signedArea(p)), 0);
  if (Math.abs(signedArea(outline)) < total * 0.98) {
    throw new CombineError("These rooms overlap. Move them so they only touch along their walls, then combine them.");
  }
  return outline;
}

/* ---------- rooms ---------- */

export interface CombineResult {
  venue: Venue;
  roomId: string;
  /** Doors, windows and partitions on walls that are now inside the room, so they went. */
  droppedOpenings: number;
  /** The rooms they were in. */
  droppedFrom: string[];
}

function worldRoom(room: VenueRoom): FloorplanRoomObject {
  const fp = room.floorplan!;
  return { ...fp.room, x: fp.mapPosition!.x * UPM, y: fp.mapPosition!.y * UPM };
}

/**
 * Combine some of a venue's rooms into one. `keepId` is the room that stays (its id, sign pack and other
 * tools' sections); the others' notes and details move to it, their sign pack too if it has none, and
 * they go. The rooms must have floor plans on the same floor of the venue map, sharing walls.
 */
export function combineRooms(venue: Venue, roomIds: string[], keepId: string, name: string, now = new Date().toISOString()): CombineResult {
  const ids = [...new Set(roomIds)];
  if (ids.length < 2) throw new CombineError("Pick at least two rooms to combine.");
  if (!ids.includes(keepId)) throw new CombineError("The room to keep has to be one of those being combined.");
  const rooms = ids.map((id) => venue.rooms.find((r) => r.id === id));
  if (rooms.some((r) => !r)) throw new CombineError("One of the rooms isn't in this venue any more. Reload the page.");
  const list = rooms as VenueRoom[];
  const placed = list.filter((r) => r.floorplan?.mapPosition);
  if (placed.length !== list.length) throw new CombineError("Put all the rooms on the venue map first: they're combined where they sit.");
  const floor = placed[0].floorplan!.mapPosition!.floorId;
  if (placed.some((r) => r.floorplan!.mapPosition!.floorId !== floor)) throw new CombineError("The rooms have to be on the same floor.");
  if (list.filter((r) => r.signage).length > 1) {
    throw new CombineError("More than one of these rooms has a sign pack. Keep one: move or remove the others first.");
  }
  const trimmed = name.trim();
  if (!trimmed) throw new CombineError("Give the combined room a name.");

  const wallM = venue.floorplan?.wallThicknessM ?? 0.3;
  const tolerance = Math.max(0.15, wallM + 0.05) * UPM;
  const worlds = list.map(worldRoom);
  const outline = unionOutlines(
    worlds.map((r) => r.points.map((p) => ({ x: r.x + p.x, y: r.y + p.y }))),
    tolerance
  );
  const keep = list.find((r) => r.id === keepId)!;
  const keptRoom = keep.floorplan!.room;
  // The kept room's look (and id), with the combined outline; its doors are placed again below.
  const shape = normaliseRoom({ ...keptRoom, name: trimmed, x: 0, y: 0, points: outline, openings: undefined, nameAt: undefined });

  // Openings stay where they are, if their wall is still an outside wall.
  const walls = roomWalls(shape);
  const near = 0.05 * UPM + tolerance;
  let dropped = 0;
  const droppedFrom = new Set<string>();
  const openings: FloorplanOpening[] = [];
  for (const [i, r] of worlds.entries()) {
    const rw = roomWalls(r);
    for (const o of r.openings ?? []) {
      const w = rw[o.wall];
      if (!w) continue;
      const centre = { x: w.a.x + w.ux * o.offset, y: w.a.y + w.uy * o.offset };
      const hit = nearestWall(walls, centre);
      const target = walls[hit.wall];
      const parallel = target ? Math.abs(target.ux * w.ux + target.uy * w.uy) > 0.98 : false;
      if (!target || hit.distance > near || !parallel) {
        dropped += 1;
        droppedFrom.add(list[i].name);
        continue;
      }
      openings.push({ ...o, wall: hit.wall, offset: round(Math.max(o.width / 2, Math.min(target.len - o.width / 2, hit.offset))) });
    }
  }
  const room = remapOpenings(shape, { ...shape, ...(openings.length ? { openings } : {}) });

  // Fixtures keep their place on the map, measured from the combined room's corner.
  // A template's fixtures are placed relative to its room's own x/y, which the map moves.
  const shift = (i: number) => ({ x: worlds[i].x - list[i].floorplan!.room.x - shape.x, y: worlds[i].y - list[i].floorplan!.room.y - shape.y });
  const fixtures: FloorplanCanvasObject[] = list.flatMap((r, i) => {
    const d = shift(i);
    return r.floorplan!.fixtures.map((f) => ({ ...f, x: round(f.x + d.x), y: round(f.y + d.y) }));
  });

  const fp = keep.floorplan!;
  // The trace image is placed relative to the room itself.
  const keepWorld = worlds[ids.indexOf(keepId)];
  const trace = fp.trace
    ? { ...fp.trace, x: round(fp.trace.x + keepWorld.x - shape.x), y: round(fp.trace.y + keepWorld.y - shape.y) }
    : undefined;
  const absorbed = list.filter((r) => r.id !== keepId);
  const poiIds = [
    ...(fp.mazemapAlsoPoiIds ?? []),
    ...absorbed.flatMap((r) => [r.floorplan?.mazemapPoiId, ...(r.floorplan?.mazemapAlsoPoiIds ?? [])])
  ].filter((v): v is number => v != null);

  const notes = [keep.notes, ...absorbed.map((r) => r.notes)].map((n) => n?.trim()).filter((n): n is string => Boolean(n));
  const seen = new Set<string>();
  const fields = [keep, ...absorbed].flatMap((r) => r.fields).filter((f) => {
    const k = `${f.label.trim().toLowerCase()}\u0000${f.value.trim().toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // A pack that printed its old room's name prints the combined room's instead.
  const packFrom = keep.signage ? keep : absorbed.find((r) => r.signage);
  const signage = packFrom?.signage ? packForRoom(packFrom.signage, packFrom.name, trimmed) : undefined;
  // Plans with the kept room on them keep its walls where they were when they take this version.
  const move = { version: fp.version + 1, x: round(shape.x - keepWorld.x), y: round(shape.y - keepWorld.y) };
  const originMoves = [...(fp.originMoves ?? []), ...(move.x || move.y ? [move] : [])].slice(-MAX_ORIGIN_MOVES);
  const formerIds = [...new Set([...(keep.formerIds ?? []), ...absorbed.flatMap((r) => [r.id, ...(r.formerIds ?? [])])])];
  const merged: VenueRoom = {
    ...keep,
    name: trimmed,
    formerIds,
    notes: [...new Set(notes)].join("\n\n") || undefined,
    fields: fields.map((f, i) => (fields.findIndex((g) => g.id === f.id) === i ? f : { ...f, id: crypto.randomUUID() })),
    ...combinePhotos(keep.photos, ...absorbed.map((r) => r.photos)),
    ...(signage ? { signage } : {}),
    floorplan: {
      version: fp.version + 1,
      updatedAt: now,
      room: { ...room, x: 0, y: 0 },
      fixtures,
      mapPosition: { floorId: floor, x: round(shape.x / UPM), y: round(shape.y / UPM) },
      ...(trace ? { trace } : {}),
      ...(originMoves.length ? { originMoves } : {}),
      ...(fp.mazemapPoiId != null ? { mazemapPoiId: fp.mazemapPoiId } : {}),
      ...(poiIds.length ? { mazemapAlsoPoiIds: [...new Set(poiIds)] } : {})
    }
  };

  let next = venue.rooms.filter((r) => !absorbed.some((a) => a.id === r.id)).map((r) => (r.id === keepId ? merged : r));
  for (const a of absorbed) next = relinkDoors(next, a.id, keepId);
  return { venue: { ...venue, rooms: next }, roomId: keepId, droppedOpenings: dropped, droppedFrom: [...droppedFrom] };
}
