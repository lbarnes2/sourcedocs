/** Browser-side helpers for events and the documents they link to. */
import type { SavedBy } from "@/types/auth";
import { readResponseError } from "@/lib/http/readError";
import type { EventDetails, EventDocumentKind, EventDocumentLink, EventRecord } from "@/types";

async function send<T>(url: string, fallback: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  });
  if (!res.ok) throw new Error(await readResponseError(res, fallback));
  return (await res.json()) as T;
}

const eventUrl = (id: string) => `/api/events/${encodeURIComponent(id)}`;

export async function fetchEvents(): Promise<EventRecord[]> {
  return (await send<{ events: EventRecord[] }>("/api/events", "Could not load events.")).events;
}

export async function fetchEvent(id: string): Promise<EventRecord> {
  return (await send<{ event: EventRecord }>(eventUrl(id), "Could not load the event.")).event;
}

export async function createEvent(details: Partial<EventDetails> & { name: string; links?: EventDocumentLink[] }): Promise<EventRecord> {
  return (await send<{ event: EventRecord }>("/api/events", "Could not add the event.", "POST", details)).event;
}

/** Send only what changed. `null` or "" clears a detail. */
export async function saveEventDetails(id: string, changes: { [K in keyof EventDetails]?: EventDetails[K] | null }): Promise<EventRecord> {
  return (await send<{ event: EventRecord }>(eventUrl(id), "Could not save the event.", "PATCH", changes)).event;
}

export async function deleteEvent(id: string): Promise<void> {
  await send(eventUrl(id), "Could not delete the event.", "DELETE");
}

export async function linkDocument(eventId: string, link: EventDocumentLink): Promise<EventRecord> {
  return (await send<{ event: EventRecord }>(`${eventUrl(eventId)}/links`, "Could not add it to the event.", "POST", link)).event;
}

export async function unlinkDocument(eventId: string, link: Pick<EventDocumentLink, "kind" | "id">): Promise<EventRecord> {
  return (
    await send<{ event: EventRecord }>(`${eventUrl(eventId)}/links`, "Could not take it off the event.", "DELETE", { kind: link.kind, id: link.id })
  ).event;
}

/* ---------- the documents themselves ---------- */

export interface DocumentKindInfo {
  kind: EventDocumentKind;
  /** "Floorplans" */
  plural: string;
  /** "floorplan", mid-sentence */
  singular: string;
  /** The tool's page: takes `?open=<document id>` and `?event=<event id>`. */
  href: string;
}

export const DOCUMENT_KINDS: DocumentKindInfo[] = [
  { kind: "banqueting", plural: "Banqueting documents", singular: "banqueting project", href: "/banqueting" },
  { kind: "floorplan", plural: "Floorplans", singular: "floorplan", href: "/floorplans" },
  { kind: "buffetMenu", plural: "Buffet menus", singular: "buffet menu", href: "/buffet-menu" },
  { kind: "barMenu", plural: "Bar menus", singular: "bar menu", href: "/bar-menu" }
];

export function documentKind(kind: EventDocumentKind): DocumentKindInfo {
  return DOCUMENT_KINDS.find((k) => k.kind === kind)!;
}

export function openDocumentHref(link: Pick<EventDocumentLink, "kind" | "id">): string {
  return `${documentKind(link.kind).href}?open=${encodeURIComponent(link.id)}`;
}

export function newDocumentHref(kind: EventDocumentKind, eventId: string): string {
  return `${documentKind(kind).href}?event=${encodeURIComponent(eventId)}`;
}

export interface SavedDocument {
  id: string;
  name: string;
  savedAt: string;
  savedBy?: SavedBy;
}

/** Every saved document of one kind, newest first. */
export async function fetchDocuments(kind: EventDocumentKind): Promise<SavedDocument[]> {
  const url = {
    banqueting: "/api/projects",
    floorplan: "/api/floorplans/saved",
    buffetMenu: "/api/buffet-menu/saved",
    barMenu: "/api/bar-menu/saved"
  }[kind];
  const data = await send<{ projects?: SavedDocument[]; items?: SavedDocument[] }>(url, `Could not list ${documentKind(kind).plural.toLowerCase()}.`);
  return (data.projects ?? data.items ?? []).map(({ id, name, savedAt, savedBy }) => ({ id, name, savedAt, savedBy }));
}
