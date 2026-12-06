/**
 * Room templates: copying a saved room (walls, doors, windows and fixtures) into a plan at the plan's
 * scale, turning a room on a plan back into a template, and updating a plan's room from a newer template.
 */
import { DEFAULT_UNITS_PER_METRE, objectBox } from "@/lib/floorplans/geometry";
import { normaliseRoom, pointInPolygon, roomWorldPoints } from "@/lib/floorplans/room";
import type { FloorplanCanvasObject, FloorplanRoomObject, FloorplanRoomTemplate, FloorplanVenue } from "@/types";

/** Templates are stored at the app's default scale, whatever scale the plan they came from used. */
export const ROOM_TEMPLATE_UNITS_PER_METRE = DEFAULT_UNITS_PER_METRE;

/** Object types a template can carry as fixtures (tables and seating belong to plans, not rooms). */
export function isFixtureType(obj: FloorplanCanvasObject): boolean {
  return obj.type === "rect" || obj.type === "circle" || obj.type === "text";
}

const tidy = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Scale an object by `k` about the plan origin, then move it by `dx`/`dy`. Covers rooms and the fixture
 * types; text keeps its font size (labels stay readable at any scale).
 */
export function scaleObject<T extends FloorplanCanvasObject>(obj: T, k: number, dx = 0, dy = 0): T {
  const base = { ...obj, x: tidy(obj.x * k + dx), y: tidy(obj.y * k + dy) };
  if (obj.type === "room") {
    return {
      ...base,
      points: obj.points.map((p) => ({ x: tidy(p.x * k), y: tidy(p.y * k) })),
      ...(obj.nameAt ? { nameAt: { x: tidy(obj.nameAt.x * k), y: tidy(obj.nameAt.y * k) } } : {}),
      openings: obj.openings?.map((o) => ({ ...o, offset: tidy(o.offset * k), width: tidy(o.width * k) }))
    } as T;
  }
  if (obj.type === "rect") return { ...base, width: tidy(obj.width * k), height: tidy(obj.height * k) } as T;
  if (obj.type === "circle") return { ...base, radius: tidy(obj.radius * k) } as T;
  return base as T;
}

/**
 * The room and fixtures from a template, at the plan's scale, with the room's top-left corner at
 * `origin`. Everything gets new ids; fixtures are tagged with the room's id.
 */
export function objectsFromTemplate(
  venue: FloorplanVenue,
  template: FloorplanRoomTemplate,
  unitsPerMetre: number,
  origin: { x: number; y: number },
  roomId: string = crypto.randomUUID()
): { room: FloorplanRoomObject; fixtures: FloorplanCanvasObject[] } {
  const k = unitsPerMetre / ROOM_TEMPLATE_UNITS_PER_METRE;
  const room: FloorplanRoomObject = {
    ...scaleObject(template.room, k, origin.x - template.room.x * k, origin.y - template.room.y * k),
    id: roomId,
    // The venue room's name: the floor plan's own copy can be out of date in older data.
    name: template.name?.trim() || template.room.name,
    source: { venueId: venue.id, templateId: template.id, version: template.version }
  };
  const fixtures = template.fixtures.map((f) => ({
    ...scaleObject(f, k, origin.x - template.room.x * k, origin.y - template.room.y * k),
    id: crypto.randomUUID(),
    roomId
  }));
  return { room, fixtures };
}

/**
 * A room on a plan (plus its fixtures) as a template's room and fixtures: back to the template scale,
 * with the room's origin at 0,0. Ids are kept, so saving the same room twice compares equal.
 */
export function templateContentFromPlan(
  room: FloorplanRoomObject,
  fixtures: FloorplanCanvasObject[],
  unitsPerMetre: number
): Pick<FloorplanRoomTemplate, "room" | "fixtures"> {
  const k = ROOM_TEMPLATE_UNITS_PER_METRE / unitsPerMetre;
  const ox = room.x;
  const oy = room.y;
  const { source: _source, locked: _locked, group: _group, context: _context, ...bare } = room;
  // Whether a partition is open is up to each plan.
  const openings = bare.openings?.map(({ open: _open, ...o }) => o);
  return {
    room: scaleObject({ ...bare, ...(openings ? { openings } : {}), x: 0, y: 0 }, k),
    fixtures: fixtures.map((f) => {
      const { roomId: _roomId, ...rest } = f;
      return scaleObject({ ...rest, x: f.x - ox, y: f.y - oy } as FloorplanCanvasObject, k);
    })
  };
}

/** Shapes on the plan standing inside the room: candidates to save with it as fixtures. */
export function fixturesInside(room: FloorplanRoomObject, objects: FloorplanCanvasObject[]): FloorplanCanvasObject[] {
  const walls = roomWorldPoints(room);
  return objects.filter((o) => {
    if (o.id === room.id || !isFixtureType(o)) return false;
    if (o.roomId === room.id) return true;
    const b = objectBox(o);
    return pointInPolygon({ x: b.cx, y: b.cy }, walls);
  });
}

/**
 * Whether two templates hold the same room and fixtures (names, notes and object ids aside: a room
 * saved back from a plan carries the plan's ids, which says nothing about whether it changed).
 */
export function sameTemplateContent(a: Pick<FloorplanRoomTemplate, "room" | "fixtures">, b: Pick<FloorplanRoomTemplate, "room" | "fixtures">): boolean {
  const comparable = (t: Pick<FloorplanRoomTemplate, "room" | "fixtures">) => {
    const { id: _roomId, name: _name, ...room } = t.room;
    // Round-trips through JSON so keys left undefined compare the same as keys left out.
    return JSON.parse(JSON.stringify([room, t.fixtures.map(({ id: _id, ...rest }) => rest)])) as unknown;
  };
  return nearlyEqual(comparable(a), comparable(b));
}

/**
 * Template coordinates go to a plan's scale and back, rounding each way, so a room saved unchanged
 * can be a few thousandths of a unit off. Anything this close is the same (0.01 units is under a millimetre).
 */
const SAME_POSITION_TOLERANCE = 0.01;

function nearlyEqual(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= SAME_POSITION_TOLERANCE;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => nearlyEqual(x, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
    return [...keys].every((k) => nearlyEqual(ao[k], bo[k]));
  }
  return a === b;
}

/**
 * The venue and template a plan's room came from. Looked up by the venue first, then by the template
 * alone (room ids are unique), so rooms still find their template after their venue is merged into another.
 */
export function findRoomSource(
  venues: FloorplanVenue[],
  source: FloorplanRoomObject["source"]
): { venue: FloorplanVenue; template: FloorplanRoomTemplate } | null {
  if (!source) return null;
  const inVenue = (venue: FloorplanVenue | undefined) => {
    const template = venue?.rooms.find((r) => r.id === source.templateId);
    return venue && template ? { venue, template } : null;
  };
  return inVenue(venues.find((v) => v.id === source.venueId)) ?? venues.map(inVenue).find((hit) => hit != null) ?? null;
}

/**
 * Where a plan's room lives now, for its floor and its name: its own template (see `findRoomSource`), or
 * the room it was combined or merged into. Updates only ever come from its own template.
 */
export function findRoomHome(
  venues: FloorplanVenue[],
  source: FloorplanRoomObject["source"]
): { venue: FloorplanVenue; template: FloorplanRoomTemplate } | null {
  if (!source) return null;
  const own = findRoomSource(venues, source);
  if (own) return own;
  for (const venue of venues) {
    const template = venue.rooms.find((r) => r.formerIds?.includes(source.templateId));
    if (template) return { venue, template };
  }
  return null;
}

/** Room id (and any former id) → name, for door labels such as "To Atrium". */
export function roomNamesOf(venues: Array<Pick<FloorplanVenue, "rooms" | "allRooms">>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of venues) {
    for (const r of v.allRooms ?? v.rooms) {
      for (const id of r.formerIds ?? []) out[id] ??= r.name;
    }
  }
  // A room's own id wins over another room's former id.
  for (const v of venues) for (const r of v.allRooms ?? v.rooms) out[r.id] = r.name;
  return out;
}

/** A room on a plan whose template has a newer version the plan hasn't taken or skipped. */
export type RoomUpdate = { room: FloorplanRoomObject; venue: FloorplanVenue; template: FloorplanRoomTemplate };

export function pendingRoomUpdates(objects: FloorplanCanvasObject[], venues: FloorplanVenue[]): RoomUpdate[] {
  const out: RoomUpdate[] = [];
  for (const o of objects) {
    if (o.type !== "room" || !o.source) continue;
    const found = findRoomSource(venues, o.source);
    if (!found) continue;
    const { venue, template } = found;
    if (template.version > o.source.version && template.version !== o.source.skippedVersion) out.push({ room: o, venue, template });
  }
  return out;
}

/**
 * How far the template's origin has moved since `version`, at the plan's scale: a left or top wall moved,
 * or rooms combined into it. Versions saved before moves were recorded count as not moving.
 */
export function originMovedSince(template: FloorplanRoomTemplate, version: number, unitsPerMetre: number): { x: number; y: number } {
  const k = unitsPerMetre / ROOM_TEMPLATE_UNITS_PER_METRE;
  let x = 0;
  let y = 0;
  for (const m of template.originMoves ?? []) {
    if (m.version > version && m.version <= template.version) {
      x += m.x;
      y += m.y;
    }
  }
  return { x: tidy(x * k), y: tidy(y * k) };
}

/**
 * Swap a plan's room (and its fixtures) for the template's current version, in the same place: where the
 * template's origin moved (a left wall moved, rooms combined into it), the room moves with it. The
 * room keeps its id and lock; everything else on the plan is left as it is.
 */
export function applyRoomUpdate(objects: FloorplanCanvasObject[], update: RoomUpdate, unitsPerMetre: number): FloorplanCanvasObject[] {
  const { room, venue, template } = update;
  const moved = originMovedSince(template, room.source?.version ?? template.version, unitsPerMetre);
  const fresh = objectsFromTemplate(venue, template, unitsPerMetre, { x: room.x + moved.x, y: room.y + moved.y }, room.id);
  const updated = normaliseRoom(fresh.room);
  // Partitions the plan had open stay open.
  const wasOpen = new Set((room.openings ?? []).filter((o) => o.open).map((o) => o.id));
  const openings = updated.openings?.map((o) => (o.kind === "partition" && wasOpen.has(o.id) ? { ...o, open: true } : o));
  // Where the plan put the room's name (or that it hid it) is kept, as long as the spot is still in the room.
  const label: Partial<FloorplanRoomObject> = {};
  if (room.hideName) label.hideName = true;
  if (room.nameAt) {
    const spot = { x: room.x + room.nameAt.x, y: room.y + room.nameAt.y };
    if (pointInPolygon(spot, roomWorldPoints(updated))) label.nameAt = { x: spot.x - updated.x, y: spot.y - updated.y };
  }
  const next: FloorplanRoomObject = {
    ...updated,
    ...label,
    ...(openings ? { openings } : {}),
    locked: room.locked,
    group: room.group,
    context: room.context
  };
  const kept = objects.filter((o) => o.roomId !== room.id);
  const at = kept.findIndex((o) => o.id === room.id);
  const out = kept.map((o) => (o.id === room.id ? next : o));
  // Fixtures go just above their room, below everything else, as when the room was first added.
  out.splice(at + 1, 0, ...fresh.fixtures);
  return out;
}
