import type { SavedBy } from "./auth";
import type { PaperOrientation, PaperSize } from "./paper";

export type CanonicalColumn =
  | "table"
  | "name"
  | "firstName"
  | "lastName"
  | "starter"
  | "main"
  | "dessert"
  | "dietary";

export type ColumnMapping = Partial<Record<CanonicalColumn, string>>;

export type RawCsvRow = Record<string, string>;

export interface GuestRecord {
  id: string;
  tableNumber: string;
  name: string;
  /** Surname for A–Z sorting, when the guest list has a last-name column or it was typed by hand. */
  lastName?: string;
  starter: string;
  main: string;
  dessert: string;
  dietaryOriginal: string;
  dietaryNormalized: string[];
}

export interface ValidationIssue {
  code:
    | "missing_required"
    | "duplicate_name"
    | "missing_choice"
    | "missing_table"
    | "skipped_row"
    | "ragged_row";
  severity: "error" | "warning";
  message: string;
  rowIndex?: number;
}

export interface ValidationReport {
  issues: ValidationIssue[];
}

export interface ThemeSettings {
  primaryColor: string;
  accentColor: string;
  textColor: string;
  eventName: string;
  eventDate?: string;
  eventSubtitle?: string;
  clientName?: string;
  clientLogoDataUrl?: string;
  venueLogoDataUrl?: string;
}

export interface TablePlanSettings {
  paperSize: PaperSize;
  orientation: PaperOrientation;
  tablesPerSheetMode: "auto" | "manual";
  tablesPerSheet: number;
  minFontSizePt: number;
  /** By-person list only: A–Z by first name (default) or by surname with letter headings. */
  sortBy?: "firstName" | "surname";
}

/** Fold-in-half A4 tent card, one per table. */
export interface TableCardSettings {
  showGuests: boolean;
  showEventName: boolean;
}

export interface PlaceCardSettings {
  stockName: string;
  /** Reference size only; place-card PDF layout uses fixed stock coordinates. */
  cardWidthMm: number;
  /** Reference size only; place-card PDF layout uses fixed stock coordinates. */
  cardHeightMm: number;
  foldOffsetMm: number;
  textOffsetXmm: number;
  textOffsetYmm: number;
  safeMarginMm: number;
  fontScale: number;
  /** Optional lines on the card; older saves omit these and print everything. */
  showTable?: boolean;
  showMenu?: boolean;
  showDietary?: boolean;
}

export interface MenuBookletSettings {
  headingFontPt: number;
  bodyFontPt: number;
  lineHeight: number;
  preMealText?: string;
  postMealText?: string;
}

export interface FloorplanSettings {
  paperSize: PaperSize;
  orientation: PaperOrientation;
  rows: number;
  columns: number;
  tableLayout: "aligned" | "staggered";
  numbering: "straight" | "snaked";
  startCorner: "topLeft" | "topRight" | "bottomLeft" | "bottomRight";
}

export type MenuCourseKey = "starter" | "main" | "dessert";
export type MenuDietaryKey = "v" | "ve" | "gf";

/** Event-specific menu card arrangement: dish order per course and dietary keys per dish. */
export interface MenuCardLayout {
  /** Dish names (as they print before long names are applied) in the order to list them. */
  order: Record<MenuCourseKey, string[]>;
  /** Dietary keys printed after a dish, e.g. "(v)". */
  keys: Record<string, MenuDietaryKey[]>;
}

/** Courses for every guest when the guest list doesn't carry choices (e.g. a 1-1-1 set menu). */
export interface SetMenu {
  starter: string;
  main: string;
  dessert: string;
}

export interface DishNameOverride {
  shortName: string;
  longName: string;
}

/** Spellings that should appear as one line on the menu card (after short-name overrides). */
export interface DishMenuDuplicateGroup {
  canonical: string;
  match: string[];
}

export interface ProfileSettings {
  id: string;
  name: string;
  theme: ThemeSettings;
  tablePlan: TablePlanSettings;
  /** Optional override used specifically for the table-plan-by-person layout. Falls back to `tablePlan` when absent. */
  tablePlanByPerson?: TablePlanSettings;
  placeCard: PlaceCardSettings;
  menuBooklet: MenuBookletSettings;
  floorplan: FloorplanSettings;
}

export type DocumentType =
  | "tablePlanByTable"
  | "tablePlanByPerson"
  | "placeCards"
  | "menuBooklet"
  | "servicePlan"
  | "tableCards"
  | "kitchenSummary"
  | "floorplan";

export interface GenerationRequest {
  documents: DocumentType[];
  bundleMode: "single" | "zip";
  theme: ThemeSettings;
  tablePlan: TablePlanSettings;
  /** Optional override used specifically for the table-plan-by-person layout. Falls back to `tablePlan` when absent. */
  tablePlanByPerson?: TablePlanSettings;
  placeCard: PlaceCardSettings;
  menuBooklet: MenuBookletSettings;
  floorplan: FloorplanSettings;
  tableCard?: TableCardSettings;
  menuCard?: MenuCardLayout;
  dishNameOverrides?: Record<string, DishNameOverride>;
  /** Merge exact dish strings (as they appear after short overrides) into one menu line. */
  dishMenuDuplicateGroups?: DishMenuDuplicateGroup[];
  normalizeGuestNamesToTitleCase?: boolean;
}

export interface EventModel {
  guests: GuestRecord[];
  byTable: Record<string, GuestRecord[]>;
  /** Table keys in print order; iterate this rather than `byTable` (object key order is not print order). */
  tableOrder: string[];
  sortedByName: GuestRecord[];
}

/** Current project bundle format; increment when shape changes. */
export type EventProjectVersion = 1;

export interface EventProjectFile {
  version: EventProjectVersion;
  id: string;
  /** Library label for this project (not necessarily the same as event name). */
  name: string;
  savedAt: string;
  /** Absent on saves made before accounts existed. */
  savedBy?: SavedBy;
  csvText: string;
  headers: string[];
  mapping: ColumnMapping;
  guests: GuestRecord[];
  issues: Array<{ severity: string; message: string; code?: string }>;
  theme: ThemeSettings;
  tablePlan: TablePlanSettings;
  tablePlanByPerson: TablePlanSettings;
  placeCard: PlaceCardSettings;
  menuBooklet: MenuBookletSettings;
  floorplan: FloorplanSettings;
  dishNameOverrides: Record<string, DishNameOverride>;
  dishMenuDuplicateGroups: Array<DishMenuDuplicateGroup & { id: string }>;
  normalizeGuestNamesToTitleCase: boolean;
  /** Older saves omit this. */
  setMenu?: SetMenu;
  /** Older saves omit this. */
  tableCard?: TableCardSettings;
  /** Older saves omit this. */
  menuCard?: MenuCardLayout;
  /** The guest list as last imported from a file, so a re-upload can tell manual edits from file changes. */
  importedGuests?: GuestRecord[];
  /** Optional capacity used to flag over-full tables while editing. */
  seatsPerTable?: number | null;
  selectedDocuments: DocumentType[];
  bundleMode: "single" | "zip";
  profileName: string;
  selectedVenueLogoKey: string | null;
  selectedClientLogoKey: string | null;
}

export interface ProjectListItem {
  id: string;
  name: string;
  savedAt: string;
  savedBy?: SavedBy;
  eventName: string;
}

export type * from "./paper";
export type * from "./signage";
export type * from "./buffetMenu";
export type * from "./floorplans";
export type * from "./venues";
export type * from "./screens";
export type * from "./events";
