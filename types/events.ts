import type { SavedBy } from "./auth";
/**
 * An event: a few shared details, where it is, and links to the documents made for it.
 *
 * The event holds the links; the documents know nothing about it. So a document can belong to several
 * events (one bar menu used all term), and deleting an event never touches its documents. Details are
 * copied into a document when it's started from the event, not kept in step afterwards.
 */

/** The kinds of saved document an event can link to. */
export type EventDocumentKind = "banqueting" | "floorplan" | "buffetMenu" | "barMenu";

export interface EventDocumentLink {
  kind: EventDocumentKind;
  id: string;
  /** The document's name when it was linked: shown if the document has since been deleted. */
  name: string;
}

/** A line of the running order. Times are "HH:MM", 24-hour; either may be blank. */
export interface RunningOrderItem {
  id: string;
  /** YYYY-MM-DD, for an event over several days. */
  day?: string;
  time?: string;
  endTime?: string;
  what: string;
  /** One of the event's rooms. */
  roomId?: string;
  notes?: string;
}

/** Who's doing what on the day: a role and a name. No phone numbers or emails until the app has accounts. */
export interface TeamMember {
  id: string;
  role: string;
  name: string;
}

/** The function sheet's written sections, in print order. */
export const FUNCTION_SHEET_NOTES = [
  { key: "setupNotes", title: "Room set-up", hint: "Layout, furniture, linen, where the signs go." },
  { key: "avNotes", title: "AV and equipment", hint: "Screens, mics, lecterns, power." },
  { key: "staffingNotes", title: "Staffing", hint: "Numbers and roles needed, arrival times." },
  { key: "cateringNotes", title: "Catering", hint: "Service style, timings for the kitchen, special requests." }
] as const;

export type FunctionSheetNoteKey = (typeof FUNCTION_SHEET_NOTES)[number]["key"];

/** What's typed on the event page. Only the name is required. */
export interface EventDetails {
  name: string;
  /** Free text, usually the booking system's reference. */
  number?: string;
  /** First day, YYYY-MM-DD: for sorting. */
  date?: string;
  /** Last day, when the event runs over several. */
  endDate?: string;
  /** How the date prints, when it isn't simply the date written out. */
  dateText?: string;
  clientName?: string;
  clientLogoKey?: string | null;
  notes?: string;
  venueId?: string | null;
  roomIds: string[];
  /** The function sheet: printed from the event page. */
  runningOrder: RunningOrderItem[];
  team: TeamMember[];
  setupNotes?: string;
  cateringNotes?: string;
  avNotes?: string;
  staffingNotes?: string;
}

export interface EventRecord extends EventDetails {
  id: string;
  links: EventDocumentLink[];
  createdAt: string;
  updatedAt: string;
  /** Who last saved it. Absent on events saved before accounts existed. */
  updatedBy?: SavedBy;
}
