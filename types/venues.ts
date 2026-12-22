import type { SavedBy } from "./auth";
/**
 * Venues and their rooms, shared by every tool.
 *
 * The venue and room records hold what's true of the place whatever the tool (name, logo, address,
 * contact details, notes, custom fields). A tool that keeps its own data about a venue or room adds
 * an optional, named section here (`signage` on the venue, `floorplan` on a room) and saves it through
 * its own API route, so saving one tool's section never overwrites another's.
 */
import type { FloorplanCanvasObject, FloorplanRoomObject, RoomTrace } from "./floorplans";
import type { AnnotationSymbolId } from "@/lib/venues/annotationSymbols";
import type { SignageThemeColors, VenueSignageSlot } from "./signage";

/** A label and value added by the user, e.g. "Fire alarm test" → "Tuesdays, 11am". */
export interface VenueField {
  id: string;
  label: string;
  value: string;
}

/**
 * A photo of a venue or room, shrunk in the browser before upload (see `lib/venues/photoFile.ts`).
 * Several rooms can share one image (a duplicated room keeps its original's photos).
 */
export interface VenuePhoto {
  id: string;
  /** Storage key, under `venue-photos/`. */
  key: string;
  caption?: string;
  /** Pixels, as uploaded. */
  width: number;
  height: number;
  /** Marks drawn over the photo, bottom first. The image itself is never changed. */
  annotations?: PhotoAnnotation[];
}

interface AnnotationBase {
  id: string;
  /** #rrggbb */
  color: string;
}

/** One union member per type, so checking `type` narrows a mark fully. */
type Mark<T extends string, Shape> = T extends string ? AnnotationBase & { type: T } & Shape : never;

/**
 * A mark on a photo (see `lib/venues/annotations.ts`). Positions and sizes are in the photo's own pixels
 * (its `width` × `height`), from the top left, so marks stay put at any size on screen or paper.
 */
export type PhotoAnnotation =
  | Mark<"ellipse" | "rect", { x: number; y: number; w: number; h: number; thick?: boolean }>
  | Mark<"line" | "arrow", { x1: number; y1: number; x2: number; y2: number; thick?: boolean }>
  /** Freehand: x, y, x, y… */
  | Mark<"pen", { points: number[]; thick?: boolean }>
  /** A label: `x`, `y` is its top left, `size` the text's height. */
  | Mark<"text", { x: number; y: number; size: number; text: string }>
  /** A badge: `x`, `y` is its centre, `size` its width and height. */
  | Mark<"symbol", { x: number; y: number; size: number; symbol: AnnotationSymbolId }>;

/** The parts of a room that aren't any one tool's: edited on the Venues page. */
export interface VenueRoomDetails {
  id: string;
  name: string;
  notes?: string;
  fields: VenueField[];
  photos?: VenuePhoto[];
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
  /**
   * Where the room sits on its venue's map: the floor, and the room's origin in metres. Absent (or on a
   * floor the venue no longer has) while the room isn't on the map. Moving it doesn't change `version`.
   */
  mapPosition?: VenueMapPosition;
  /** An image kept under the room to trace over (room editor only). Changing it doesn't change `version`. */
  trace?: RoomTrace;
  /** How far the room's origin moved when it became each version (see `RoomOriginMove`). */
  originMoves?: RoomOriginMove[];
  /** The MazeMap room it was brought in from, so importing again skips it. */
  mazemapPoiId?: number;
  /** MazeMap rooms combined into it (rooms MazeMap splits that are one space), so importing again skips them too. */
  mazemapAlsoPoiIds?: number[];
}

/**
 * The room's origin (the top-left of its walls) moved when it became `version`: its left or top wall
 * moved, or rooms were combined into it. Template units, in the room's old coordinates. A plan taking the
 * update moves the room by as much, so its walls stay where they were.
 */
export interface RoomOriginMove {
  version: number;
  x: number;
  y: number;
}

/** A room's place on the venue map (Floorplans tool). */
export interface VenueMapPosition {
  floorId: string;
  /** Metres. */
  x: number;
  y: number;
}

/** One floor of a venue's map. Rooms only line up with rooms on the same floor. */
export interface VenueFloor {
  id: string;
  name: string;
}

/** Floorplans tool: the venue's map settings. Rooms keep their own place in `VenueRoomFloorplan.mapPosition`. */
export interface VenueFloorplan {
  /** Kept between facing walls when rooms snap together (templates are drawn to inside dimensions). */
  wallThicknessM: number;
  /** In order, lowest first. */
  floors: VenueFloor[];
  /** Set by the first rooms brought in from MazeMap, so rooms brought in later line up with them. */
  mazemap?: VenueMazemapAnchor;
}

/**
 * How MazeMap's longitude and latitude become venue map metres: measured from `lon`/`lat`, turned by
 * `angle` degrees (so the building's walls run square to the grid), then moved by `x`/`y`.
 */
export interface VenueMazemapAnchor {
  lon: number;
  lat: number;
  angle: number;
  x: number;
  y: number;
}

export interface VenueRoom extends VenueRoomDetails {
  /**
   * Ids of rooms combined or merged into this one. Plans made from those rooms still find their floor
   * and their room's name through it (they aren't offered its floor plan as an update).
   */
  formerIds?: string[];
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
  photos?: VenuePhoto[];
}

export interface Venue extends VenueDetails {
  updatedAt: string;
  /** Who last saved it, from any tool. Absent on venues saved before accounts existed. */
  updatedBy?: SavedBy;
  rooms: VenueRoom[];
  /** Signage tool: the venue's sign pack. Absent until one is set up. */
  signage?: VenueSignagePack;
  /** Floorplans tool: floors and wall thickness for the venue map. Absent until the map is first saved. */
  floorplan?: VenueFloorplan;
}

/** Saving a venue's details: its rooms' details in order. A room id not stored yet adds a room. */
export interface VenueDetailsUpdate extends Omit<VenueDetails, "id"> {
  rooms: Array<
    VenueRoomDetails & {
      /** New rooms only: copy this room's tool sections. */
      copyOf?: string;
      /** Added on the page since it loaded (rather than a stored room the page knew about). */
      added?: boolean;
    }
  >;
  /** Rooms the user removed. Stored rooms neither listed in `rooms` nor here are kept. */
  removedRoomIds?: string[];
  /**
   * The details as the page loaded them. Only what differs from them is saved, so a page left open
   * doesn't undo what was saved from another device since (see `lib/venues/mergeEdits.ts`).
   */
  base?: Omit<VenueDetails, "id"> & { rooms: VenueRoomDetails[] };
}
