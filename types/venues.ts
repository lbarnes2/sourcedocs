/**
 * Venues and their rooms, shared by every tool.
 *
 * The venue and room records hold what's true of the place whatever the tool (name, logo, address,
 * contact details, notes, custom fields). A tool that keeps its own data about a venue or room adds
 * an optional, named section here (`signage` on the venue, `floorplan` on a room) and saves it through
 * its own API route, so saving one tool's section never overwrites another's.
 */
import type { FloorplanCanvasObject, FloorplanRoomObject } from "./floorplans";
import type { SignageThemeColors, VenueSignageSlot } from "./signage";

/** A label and value added by the user, e.g. "Fire alarm test" → "Tuesdays, 11am". */
export interface VenueField {
  id: string;
  label: string;
  value: string;
}

/** The parts of a room that aren't any one tool's: edited on the Venues page. */
export interface VenueRoomDetails {
  id: string;
  name: string;
  notes?: string;
  fields: VenueField[];
}

/**
 * A room's floor plan template: walls, doors, windows and fixtures. Stored at
 * `ROOM_TEMPLATE_UNITS_PER_METRE`, with the room's origin at 0,0 and fixtures relative to it.
 */
export interface VenueRoomFloorplan {
  /** Goes up by one each time the room or its fixtures change. */
  version: number;
  updatedAt: string;
  room: FloorplanRoomObject;
  fixtures: FloorplanCanvasObject[];
}

export interface VenueRoom extends VenueRoomDetails {
  /** Floorplans tool: the room's template. Absent until a floor plan is drawn. */
  floorplan?: VenueRoomFloorplan;
  /** Signage tool: signs that direct people to this room. Its room line defaults to the room's name. */
  signage?: VenueSignagePack;
}

/** A sign pack (Signage tool): the signs to print for every event at a venue, or in one of its rooms. */
export interface VenueSignagePack {
  slots: VenueSignageSlot[];
  theme: SignageThemeColors;
  /** Shown below the event name on signs. */
  venueLabel?: string;
  /** Line under the venue line: the room. A room's pack prints the room's name when this is blank. */
  subVenueLabel?: string;
  /** Client logo library key printed by default. */
  clientLogoKey?: string;
}

/** The parts of a venue that aren't any one tool's: edited on the Venues page. */
export interface VenueDetails {
  id: string;
  name: string;
  /** Venue logo (logo library key), used by every tool that prints one. */
  logoKey?: string | null;
  address?: string;
  phone?: string;
  email?: string;
  notes?: string;
  fields: VenueField[];
}

export interface Venue extends VenueDetails {
  updatedAt: string;
  rooms: VenueRoom[];
  /** Signage tool: the venue's sign pack. Absent until one is set up. */
  signage?: VenueSignagePack;
}

/** Saving a venue's details: its rooms' details in order. A room id not stored yet adds a room. */
export interface VenueDetailsUpdate extends Omit<VenueDetails, "id"> {
  rooms: Array<VenueRoomDetails & { /** New rooms only: copy this room's tool sections. */ copyOf?: string }>;
  /** Rooms the user removed. Stored rooms neither listed in `rooms` nor here are kept. */
  removedRoomIds?: string[];
}
