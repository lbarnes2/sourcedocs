import type { EventDetails, Venue, VenueRoom } from "@/types";

/**
 * Where an event is, as the venues stand now. Rooms keep their ids when venues merge, and a combined room
 * remembers the ids it was made from, so an event set up before either still finds its rooms.
 */
export function eventPlace(event: Pick<EventDetails, "venueId" | "roomIds">, venues: Venue[]): { venue: Venue; rooms: VenueRoom[] } | null {
  const has = (room: VenueRoom) => event.roomIds.some((id) => room.id === id || room.formerIds?.includes(id));
  const venue = venues.find((v) => v.id === event.venueId) ?? venues.find((v) => v.rooms.some(has));
  return venue ? { venue, rooms: venue.rooms.filter(has) } : null;
}
