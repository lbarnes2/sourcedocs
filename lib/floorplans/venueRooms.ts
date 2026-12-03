/**
 * The Floorplans tool's section of a venue: each room's floor plan template. Turns shared venues into
 * the venue → room template view the plan editor works with, and saves a template back into its room.
 */
import { sameTemplateContent } from "@/lib/floorplans/roomTemplates";
import type { VenueMapPayload } from "@/lib/validation/floorplanSchemas";
import type { FloorplanRoomTemplate, FloorplanVenue, Venue, VenueRoom } from "@/types";

/** A room's floor plan template, or null while the room has no floor plan. */
export function templateOf(room: VenueRoom): FloorplanRoomTemplate | null {
  if (!room.floorplan) return null;
  const { version, updatedAt, room: shape, fixtures, mapPosition } = room.floorplan;
  return { id: room.id, name: room.name, notes: room.notes, version, updatedAt, room: shape, fixtures, ...(mapPosition ? { mapPosition } : {}) };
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
    allRooms: venue.rooms.map((r) => ({ id: r.id, name: r.name }))
  };
}

/**
 * Put a template into its room (adding the room if it's new). Versions are worked out here, not taken
 * from the client: a new floor plan starts at 1, and one whose walls or fixtures changed goes up by one.
 * The room's name and notes follow the template; its custom fields and other tools' sections are kept.
 */
export function withRoomTemplate(venue: Venue, template: FloorplanRoomTemplate, mapShift?: { x: number; y: number }): Venue {
  const now = new Date().toISOString();
  const stored = venue.rooms.find((r) => r.id === template.id);
  const before = stored?.floorplan;
  const content = { room: template.room, fixtures: template.fixtures };
  // The room keeps its place on the venue map: that's the map's to change, not the template's. When its
  // origin moved (its left or top wall did), the place moves with it so the walls stay where they were.
  const at = before?.mapPosition;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const kept = at ? { mapPosition: at } : {};
  const shifted = at
    ? { mapPosition: mapShift ? { ...at, x: round(at.x + mapShift.x), y: round(at.y + mapShift.y) } : at }
    : {};
  // Unchanged walls mean an unmoved origin, whatever the client worked out.
  // A room drawn straight onto the venue map comes with its place, on a floor the map has.
  const placed = template.mapPosition && venue.floorplan?.floors?.some((f) => f.id === template.mapPosition?.floorId);
  const floorplan = !before
    ? { version: 1, updatedAt: now, ...content, ...(placed ? { mapPosition: template.mapPosition } : {}) }
    : sameTemplateContent(before, content)
      ? { version: before.version, updatedAt: before.updatedAt, ...content, ...kept }
      : { version: before.version + 1, updatedAt: now, ...content, ...shifted };
  const room: VenueRoom = {
    ...(stored ?? { id: template.id, fields: [] }),
    name: template.name,
    notes: template.notes?.trim() || undefined,
    floorplan
  };
  return {
    ...venue,
    rooms: stored ? venue.rooms.map((r) => (r.id === room.id ? room : r)) : [...venue.rooms, room]
  };
}

/**
 * Save the venue map: its floors and wall thickness, and where rooms sit. A room listed with null comes
 * off the map; a room not listed keeps its place. A place on a floor that's no longer there is dropped.
 */
export function withVenueMap(venue: Venue, map: VenueMapPayload): Venue {
  if (new Set(map.floors.map((f) => f.id)).size !== map.floors.length) throw new Error("Two floors share an id.");
  const known = new Set(map.floors.map((f) => f.id));
  return {
    ...venue,
    floorplan: { wallThicknessM: map.wallThicknessM, floors: map.floors },
    rooms: venue.rooms.map((room) => {
      if (!room.floorplan) return room;
      const listed = Object.prototype.hasOwnProperty.call(map.positions, room.id) ? map.positions[room.id] : undefined;
      let position = listed === undefined ? room.floorplan.mapPosition : (listed ?? undefined);
      if (position && !known.has(position.floorId)) position = undefined;
      const { mapPosition: _previous, ...rest } = room.floorplan;
      return { ...room, floorplan: position ? { ...rest, mapPosition: position } : rest };
    })
  };
}
