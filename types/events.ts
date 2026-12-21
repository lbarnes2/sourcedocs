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
}

export interface EventRecord extends EventDetails {
  id: string;
  links: EventDocumentLink[];
  createdAt: string;
  updatedAt: string;
}
