import type { SavedBy } from "./auth";
import type { PaperOrientation, PaperSize } from "./paper";
import type { ThemeSettings } from "./index";
import type { RoomOriginMove, VenueFloor, VenueMapPosition } from "./venues";

export type FloorplanObjectType = "table" | "rect" | "circle" | "text" | "seating" | "room";

export interface FloorplanBaseObject {
  id: string;
  type: FloorplanObjectType;
  x: number;
  y: number;
  /** A fixture of this room (pillar, built-in bar, keep-clear zone…): it came with the room's template. */
  roomId?: string;
}

export type FloorplanTableShape = "round" | "rect";

/**
 * A table. `x`/`y` is the table centre. Every field after `radius` is optional so plans saved
 * before they existed still load: a missing `shape` is round, missing `seats` is 8.
 */
export interface FloorplanTableObject extends FloorplanBaseObject {
  type: "table";
  tableNumber: string;
  /** Round tables: the radius. Rectangular tables: kept at half the shorter side. */
  radius: number;
  shape?: FloorplanTableShape;
  seats?: number;
  /** Rectangular tables only. */
  width?: number;
  height?: number;
  /** Degrees, clockwise, about the table centre. */
  rotation?: number;
  /** Round tables only: degrees of the ring that carry chairs (360 = all the way round, cabaret < 360). */
  seatSpan?: number;
  /** Rectangular tables only: chairs on the front (lower) side only, e.g. a top table. */
  seatsOneSide?: boolean;
  /** Printed instead of "Table N", e.g. "Top table". */
  label?: string;
  /** Hex colour overriding the default table fill. */
  fill?: string;
}

/** `x`/`y` is the top-left corner of the unrotated rectangle. */
export interface FloorplanRectObject extends FloorplanBaseObject {
  type: "rect";
  width: number;
  height: number;
  rotation?: number;
  label?: string;
  /** Hex colour, or "none" for an outline only. */
  fill?: string;
  /** An exit (fire exit or main doors); its longer side counts towards total exit width. */
  exit?: boolean;
  /** A keep-clear zone: drawn hatched, and tables, seating and the fill tools stay off it. */
  keepClear?: boolean;
  /**
   * The stage, which Auto layout, Fill an area and the front-row measurement work from. Unset: a shape
   * labelled "stage" counts, so older plans keep working.
   */
  stage?: boolean;
}

export interface FloorplanCircleObject extends FloorplanBaseObject {
  type: "circle";
  radius: number;
  label?: string;
  fill?: string;
}

/** `x`/`y` is the top-left corner of the unrotated text box. */
export interface FloorplanTextObject extends FloorplanBaseObject {
  type: "text";
  text: string;
  fontSize: number;
  rotation?: number;
  bold?: boolean;
  color?: string;
}

/**
 * A block of theatre-style chairs in straight rows, drawn from these settings rather than stored chair
 * by chair. `x`/`y` is the block centre. Unrotated, the block faces up the page: row 0 is the front row
 * at the top (nearest the stage) and each chair's back is on its lower edge. Lengths are canvas units.
 */
export interface FloorplanSeatingObject extends FloorplanBaseObject {
  type: "seating";
  name?: string;
  rows: number;
  seatsPerRow: number;
  chairWidth: number;
  chairDepth: number;
  /** Centre to centre across a row. */
  seatSpacing: number;
  /** Front of one row to the front of the next. The seatway (clear gap between rows) is rowPitch − chairDepth. */
  rowPitch: number;
  /** Aisles inside the block, as "after this many seats" (e.g. [7] puts an aisle after the 7th seat). */
  aisles?: number[];
  /** Clear width of the aisles inside the block, chair edge to chair edge. */
  aisleWidth?: number;
  rotation?: number;
  /** Seats taken out of the block, as "row:seat" (both from 0). */
  removed?: string[];
  /** Chair positions kept clear as wheelchair spaces, as "row:seat". Not counted as chairs. */
  wheelchair?: string[];
  /** The chair preset the size came from, if any. */
  chairPreset?: string;
  /** Straight (default), curved round a point in front, or chevron (two angled wings). */
  rowShape?: "straight" | "curved" | "chevron";
  /** Curved rows: distance from the point they curve round to the front-row chair centres (plan units). */
  curveRadius?: number;
  /** Chevron rows: how far each wing is turned, in degrees. */
  chevronAngle?: number;
}

/**
 * A room: its walls as a closed outline of corners. `x`/`y` is the origin the corners are measured
 * from (kept at the top-left of their bounding box); corners run round the room in order, and wall `i`
 * runs from corner `i` to corner `i + 1` (the last wall closes back to corner 0).
 */
export interface FloorplanRoomObject extends FloorplanBaseObject {
  type: "room";
  name?: string;
  /** Where the name is drawn: its middle, relative to x/y like the corners. Unset: the top-left corner. */
  nameAt?: { x: number; y: number };
  /** Leave the name off the plan (and the printout), e.g. where furniture or a door would cover it. */
  hideName?: boolean;
  points: Array<{ x: number; y: number }>;
  /** Locked rooms can't be moved or reshaped on the canvas (they can still be selected). */
  locked?: boolean;
  /** Doors, windows and openings in the walls. */
  openings?: FloorplanOpening[];
  /** The room template this room was copied from. */
  source?: FloorplanRoomSource;
  /** Drawn faded for orientation (where guests arrive, where registration is); left out of areas and exits. */
  context?: boolean;
  /**
   * Rooms brought in together from one floor of a venue map share a group: they're lined up with each
   * other and move as one. Detach clears it.
   */
  group?: string;
}

/** Where a room on a plan came from, so the plan can offer to update it when the template changes. */
export interface FloorplanRoomSource {
  venueId: string;
  templateId: string;
  /** The template's version when it was copied in (or last updated). */
  version: number;
  /** A newer version the plan chose to keep the old room over. */
  skippedVersion?: number;
}

/**
 * A room kept for reuse: its walls, doors and windows, and its fixtures (pillars, built-in bars and
 * stages, exits, keep-clear zones). Stored at `ROOM_TEMPLATE_UNITS_PER_METRE`, with the room's
 * origin at 0,0 and fixtures placed relative to it.
 */
export interface FloorplanRoomTemplate {
  id: string;
  name: string;
  /** Goes up by one each time the room or its fixtures change. */
  version: number;
  updatedAt: string;
  notes?: string;
  room: FloorplanRoomObject;
  fixtures: FloorplanCanvasObject[];
  /** Where the room sits on its venue's map, if it's on one of the venue's floors. */
  mapPosition?: VenueMapPosition;
  /** An image of the room (a floor plan, a screenshot) kept under it to trace over. */
  trace?: RoomTrace;
  /** How far the room's origin moved at each version, so plans taking an update keep it in place. */
  originMoves?: RoomOriginMove[];
  /** Rooms combined or merged into this one (see `VenueRoom.formerIds`). */
  formerIds?: string[];
}

/**
 * An image kept under a room template to trace the walls over. It's only shown in the room editor: never
 * on plans or in print, and changing it doesn't change the room's version.
 */
export interface RoomTrace {
  /** Storage key of the image. */
  key: string;
  /** Its top-left corner and size in template units, relative to the room's origin. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Set once two points on it have been given a real distance. */
  scaled?: boolean;
  /** 0.1 to 1 (default 0.5). */
  opacity?: number;
  hidden?: boolean;
}

export interface FloorplanVenue {
  id: string;
  name: string;
  /** Venue logo (logo library key) to put on plans that use this venue's rooms. */
  logoKey?: string | null;
  updatedAt: string;
  rooms: FloorplanRoomTemplate[];
  /** The venue map's floors, lowest first (empty until the map is saved). */
  floors?: VenueFloor[];
  /** Every room in the venue, with a floor plan or not: what a door can lead to. */
  allRooms?: Array<{ id: string; name: string; formerIds?: string[] }>;
}

/** A partition is an openable wall (an airwall): set open or closed on each plan. */
export type FloorplanOpeningKind = "door" | "double-door" | "window" | "opening" | "partition";

/**
 * A door, window or opening in a room's wall. It belongs to a wall by index and sits `offset` along it
 * (from the wall's start corner to the opening's centre), so it stays on its wall when the room is
 * reshaped. Lengths are plan units.
 */
export interface FloorplanOpening {
  id: string;
  kind: FloorplanOpeningKind;
  wall: number;
  offset: number;
  width: number;
  /** Doors: which way they open. Default "in". */
  swing?: "in" | "out";
  /** Single doors: which jamb the hinge is on, the wall's start or end. Default "start". */
  hinge?: "start" | "end";
  /** Counts towards the plan's total exit width. */
  exit?: boolean;
  /**
   * Doors and openings: where they go when the room on the other side isn't drawn next to it.
   * "outside", or a room's id in the same venue. On a plan, a room lined up against the wall wins.
   */
  leadsTo?: string;
  /**
   * Partitions: open on this plan (not kept in room templates). Open, the wall isn't drawn and the rooms
   * either side count as one space; with no room on the other side it stays closed.
   */
  open?: boolean;
  /** e.g. "Fire exit 2", "Main doors". */
  label?: string;
}

export type FloorplanCanvasObject =
  | FloorplanRoomObject
  | FloorplanTableObject
  | FloorplanRectObject
  | FloorplanCircleObject
  | FloorplanTextObject
  | FloorplanSeatingObject;

export interface FloorplanMetadata {
  title: string;
  subtitle: string;
}

export interface FloorplanCanvasSettings {
  paperSize: PaperSize;
  orientation: PaperOrientation;
  gridSize: number;
  /** Canvas units per metre; enables the scale bar and metre readouts. */
  unitsPerMetre?: number | null;
}

export interface FloorplanPrintOptions {
  /** Footer with table / seat / guest totals (plus keys for the options below). */
  legend: boolean;
  /** "8/10" guest count under each table label. Needs a linked guest list. */
  guestCounts: boolean;
  /** Tint tables by how full they are. Needs a linked guest list. */
  colorByOccupancy: boolean;
  /** Extra page(s) listing every table's guests. Needs a linked guest list. */
  guestListPage: boolean;
  /** Needs `canvas.unitsPerMetre`. */
  scaleBar: boolean;
  /** Print at a true 1:N scale (needs `canvas.unitsPerMetre`); null fits the plan to the page. */
  fixedScale?: number | null;
  /** A page for each venue-map floor the plan's rooms are on (when they're on two or more). */
  pagePerFloor?: boolean;
}

/** The theatre-seating generator's form, saved with the plan. Lengths in metres. */
export interface FloorplanTheatreSettings {
  totalSeats?: number;
  seatsPerRow?: number;
  aisles?: number;
  aisleWidthM?: number;
  /** Make each section between aisles its own block (easier to move), rather than one block with aisles in it. */
  splitAtAisles?: boolean;
  /** Start a new block (with a cross-aisle) every N rows; 0 or missing for none. */
  crossAisleEvery?: number;
  chairPreset?: string;
  seatwayM?: number;
  frontDistanceM?: number;
  facing?: "up" | "down" | "left" | "right";
  /** Filling an area: the most seats allowed between aisles (aisles are added to keep within it). */
  maxRun?: number;
  rowShape?: "straight" | "curved" | "chevron";
  /** Curved rows: front-row radius in metres; 0 picks one from the row length. */
  curveRadiusM?: number;
  chevronAngle?: number;
}

/** "Fill an area" with banquet tables; table style, size, seats, layout and numbering share the auto layout fields. */
export interface FloorplanBanquetFillSettings {
  /** Clear floor between neighbouring tables' chairs, chair back to chair back. */
  gangwayM?: number;
  /** Stop at this many tables; missing or null for as many as fit. */
  maxTables?: number | null;
  /** Cabaret tables: which way the open side of the table faces (towards the stage). */
  facing?: "up" | "down" | "left" | "right";
}

/** The user's own figures to compare the plan's measurements against (metres, seats). Nothing is a rule. */
export interface FloorplanLimits {
  minAisleM?: number | null;
  minSeatwayM?: number | null;
  maxSeatsBetweenAisles?: number | null;
  minFrontDistanceM?: number | null;
  maxCapacity?: number | null;
  minExitWidthM?: number | null;
}

export interface FloorplanAutoLayoutSettings {
  paperSize: PaperSize;
  orientation: PaperOrientation;
  rows: number;
  columns: number;
  tableLayout: "aligned" | "staggered";
  /**
   * When `tableLayout` is `staggered` (brick): offset odd rows horizontally, or odd columns vertically.
   * Defaults to horizontal when omitted (matches classic brick / banqueting floorplan).
   */
  staggerAxis?: "horizontal" | "vertical";
  numbering: "straight" | "snaked";
  startCorner: "topLeft" | "topRight" | "bottomLeft" | "bottomRight";
  /* The rest of the generator form, saved so a plan reopens with the settings it was made with. */
  tableCount?: number;
  tableStyle?: "round" | "cabaret" | "long";
  roundSize?: "6ft" | "5ft";
  seatsPerTable?: number;
  topTable?: boolean;
  useGuestNumbers?: boolean;
  /** Which generator the Auto layout form shows. */
  generator?: "tables" | "theatre";
  theatre?: FloorplanTheatreSettings;
  banquet?: FloorplanBanquetFillSettings;
  /** Which kind of fill the Fill an area dialog last made. */
  fillKind?: "theatre" | "banquet";
}

export interface FloorplanDocument {
  version: 1;
  id: string;
  name: string;
  savedAt: string;
  /** Absent on saves made before accounts existed. */
  savedBy?: SavedBy;
  metadata: FloorplanMetadata;
  canvas: FloorplanCanvasSettings;
  objects: FloorplanCanvasObject[];
  autoLayout: FloorplanAutoLayoutSettings;
  themeSnapshot: ThemeSettings;
  selectedClientLogoKey?: string | null;
  selectedVenueLogoKey?: string | null;
  /** Saved event project whose guest list drives guest counts and checks. */
  projectId?: string | null;
  print?: FloorplanPrintOptions;
  limits?: FloorplanLimits;
}

export interface FloorplanListItem {
  id: string;
  name: string;
  savedAt: string;
  savedBy?: SavedBy;
  title: string;
}

