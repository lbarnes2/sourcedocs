/**
 * The Floorplans tool's section of a venue: each room's floor plan template. Turns shared venues into
 * the venue → room template view the plan editor works with, and saves a template back into its room.
 */
import { ROOM_TEMPLATE_UNITS_PER_METRE, sameTemplateContent } from "@/lib/floorplans/roomTemplates";
import type { VenueMapPayload } from "@/lib/validation/floorplanSchemas";
import { withRoomName } from "@/lib/venues/roomName";
import type { FloorplanRoomTemplate, FloorplanVenue, RoomTrace, Venue, VenueRoom } from "@/types";

/** Origin moves kept per room: plenty to cover plans made many versions ago. */
export const MAX_ORIGIN_MOVES = 100;

/** A room's floor plan template, or null while the room has no floor plan. */
export function templateOf(room: VenueRoom): FloorplanRoomTemplate | null {
  if (!room.floorplan) return null;
  const { version, updatedAt, room: shape, fixtures, mapPosition, trace, originMoves } = room.floorplan;
  return {
    id: room.id,
    name: room.name,
    notes: room.notes,
    version,
    updatedAt,
    room: shape,
    fixtures,
    ...(mapPosition ? { mapPosition } : {}),
    ...(trace ? { trace } : {}),
    ...(originMoves?.length ? { originMoves } : {}),
    ...(room.formerIds?.length ? { formerIds: room.formerIds } : {})
  };
}

/** A venue as the plan editor sees it: only the rooms that have a floor plan. */
export function floorplanVenueOf(venue: Venue): FloorplanVenue {
  const floors = venue.floorplan?.floors ?? [];
  const known = new Set(floors.map((f) => f.id));
  return {
    id: venue.id,
    name: venue.name,
    logoKey: venue.logoKey ?? null,
    updatedAt: venue.updatedAt,
    rooms: venue.rooms
      .map(templateOf)
      .filter((t): t is FloorplanRoomTemplate => t != null)
      // A place on a floor the venue no longer has counts as not on the map.
      .map(({ mapPosition, ...t }) => (mapPosition && known.has(mapPosition.floorId) ? { ...t, mapPosition } : t)),
    floors,
    allRooms: venue.rooms.map((r) => ({ id: r.id, name: r.name, ...(r.formerIds?.length ? { formerIds: r.formerIds } : {}) }))
  };
}

/**
 * Put a template into its room (adding the room if it's new). Versions are worked out here, not taken
 * from the client: a new floor plan starts at 1, and one whose walls or fixtures changed goes up by one.
 * The room's name and notes follow the template; its custom fields and other tools' sections are kept.
 */
export function withRoomTemplate(
  venue: Venue,
  template: Omit<FloorplanRoomTemplate, "trace">,
  mapShift?: { x: number; y: number },
  /** The image to trace over: null takes it away; undefined keeps the room's (moved with its origin). */
  trace?: RoomTrace | null
): Venue {
  const now = new Date().toISOString();
  const stored = venue.rooms.find((r) => r.id === template.id);
  const before = stored?.floorplan;
  // The room's name is the venue room's: the floor plan's copy of it follows (it isn't part of the version).
  const content = { room: { ...template.room, name: template.name }, fixtures: template.fixtures };
  // The room keeps its place on the venue map: that's the map's to change, not the template's. When its
  // origin moved (its left or top wall did), the place moves with it so the walls stay where they were.
  const at = before?.mapPosition;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const kept = at ? { mapPosition: at } : {};
  const shifted = at
    ? { mapPosition: mapShift ? { ...at, x: round(at.x + mapShift.x), y: round(at.y + mapShift.y) } : at }
    : {};
  // The image to trace over sits relative to the room's origin, so a kept one moves back by as much as the
  // origin moved, to stay where it was under the walls. It never changes the version.
  const unitShift = mapShift && !sameTemplateContent(before ?? content, content) ? mapShift : null;
  const keptTrace =
    trace === undefined && before?.trace
      ? unitShift
        ? { ...before.trace, x: round(before.trace.x - unitShift.x * ROOM_TEMPLATE_UNITS_PER_METRE), y: round(before.trace.y - unitShift.y * ROOM_TEMPLATE_UNITS_PER_METRE) }
        : before.trace
      : (trace ?? undefined);
  const withTrace = keptTrace ? { trace: keptTrace } : {};
  // A new version whose origin moved says how far, so plans taking the update keep the walls in place.
  const moved = unitShift ? { version: (before?.version ?? 0) + 1, x: round(unitShift.x * ROOM_TEMPLATE_UNITS_PER_METRE), y: round(unitShift.y * ROOM_TEMPLATE_UNITS_PER_METRE) } : null;
  const moves = [...(before?.originMoves ?? []), ...(moved && (moved.x || moved.y) ? [moved] : [])].slice(-MAX_ORIGIN_MOVES);
  const withMoves = moves.length ? { originMoves: moves } : {};
  // Where it came from in MazeMap stays with it, so importing again still skips it.
  const origin = {
    ...(before?.mazemapPoiId != null ? { mazemapPoiId: before.mazemapPoiId } : {}),
    ...(before?.mazemapAlsoPoiIds?.length ? { mazemapAlsoPoiIds: before.mazemapAlsoPoiIds } : {})
  };
  // Unchanged walls mean an unmoved origin, whatever the client worked out.
  const floorplan = !before
    ? { version: 1, updatedAt: now, ...content, ...withTrace }
    : sameTemplateContent(before, content)
      ? { version: before.version, updatedAt: before.updatedAt, ...content, ...kept, ...withTrace, ...origin, ...withMoves }
      : { version: before.version + 1, updatedAt: now, ...content, ...shifted, ...withTrace, ...origin, ...withMoves };
  // Renamed here (the room editor's name field): a sign pack that printed the old name follows.
  const room: VenueRoom = withRoomName(
    { ...(stored ?? { id: template.id, name: template.name, fields: [] }), notes: template.notes?.trim() || undefined, floorplan },
    template.name
  );
  return {
    ...venue,
    rooms: stored ? venue.rooms.map((r) => (r.id === room.id ? room : r)) : [...venue.rooms, room]
  };
}

/**
 * Save the venue map: its floors and wall thickness, where rooms sit, and rooms renamed on it. A room listed with null comes
 * off the map; a room not listed keeps its place. A place on a floor that's no longer there is dropped.
 */
export function withVenueMap(venue: Venue, map: VenueMapPayload): Venue {
  if (new Set(map.floors.map((f) => f.id)).size !== map.floors.length) throw new Error("Two floors share an id.");
  const known = new Set(map.floors.map((f) => f.id));
  return {
    ...venue,
    floorplan: {
      wallThicknessM: map.wallThicknessM,
      floors: map.floors,
      ...(venue.floorplan?.mazemap ? { mazemap: venue.floorplan.mazemap } : {})
    },
    rooms: venue.rooms.map((original) => {
      const renamed = map.names?.[original.id];
      const room = renamed && renamed !== original.name ? withRoomName(original, renamed) : original;
      if (!room.floorplan) return room;
      const listed = Object.prototype.hasOwnProperty.call(map.positions, room.id) ? map.positions[room.id] : undefined;
      let position = listed === undefined ? room.floorplan.mapPosition : (listed ?? undefined);
      if (position && !known.has(position.floorId)) position = undefined;
      const { mapPosition: _previous, ...rest } = room.floorplan;
      return { ...room, floorplan: position ? { ...rest, mapPosition: position } : rest };
    })
  };
}
