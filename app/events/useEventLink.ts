"use client";

import { useEffect, useRef, useState } from "react";
import { fetchEvent, fetchEvents, linkDocument } from "@/lib/events/client";
import type { EventDocumentKind, EventDocumentLink, EventRecord } from "@/types";

export interface EventLink {
  kind: EventDocumentKind;
  /** The open document's id, null until it's saved. */
  docId: string | null;
  events: EventRecord[] | null;
  /** The event a document that isn't saved yet will be added to. */
  pending: EventRecord | null;
  error: string;
  clearError: () => void;
  setPending: (event: EventRecord | null) => void;
  /** Call once a document is saved: adds it to the event it was started for. */
  saved: (id: string, name: string) => Promise<void>;
  /** Add a saved document to an event. */
  add: (eventId: string, link: EventDocumentLink) => Promise<void>;
  /** An event made from the open document. */
  created: (event: EventRecord) => void;
}

/**
 * Ties a tool's page to events: opens what the address asks for (`?open=<document>`, or `?event=<event>` for
 * a new document started from an event), keeps `?open=` in step with the open document so a reload or Back
 * returns to it, and adds a new document to its event the first time it's saved.
 */
export function useEventLink(
  kind: EventDocumentKind,
  docId: string | null,
  handlers: {
    open: (id: string) => unknown;
    start: (event: EventRecord) => unknown;
    /** False while the page is still loading something that would overwrite what's opened. */
    ready?: boolean;
  }
): EventLink {
  const [events, setEvents] = useState<EventRecord[] | null>(null);
  const [pending, setPendingState] = useState<EventRecord | null>(null);
  // Read when a save finishes, by which time the page may have moved on.
  const pendingRef = useRef<EventRecord | null>(null);
  const [error, setError] = useState("");
  const latest = useRef(handlers);
  latest.current = handlers;

  const setPending = (event: EventRecord | null) => {
    pendingRef.current = event;
    setPendingState(event);
  };
  const replace = (event: EventRecord) => setEvents((list) => [...(list ?? []).filter((e) => e.id !== event.id), event]);

  useEffect(() => {
    fetchEvents()
      .then(setEvents)
      // Events are an extra here: the tool works without them.
      .catch(() => undefined);
  }, []);

  const started = useRef(false);
  const ready = handlers.ready ?? true;
  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const open = params.get("open");
    const eventId = params.get("event");
    if (open) {
      void latest.current.open(open);
      return;
    }
    if (!eventId) return;
    fetchEvent(eventId)
      .then((event) => {
        setPending(event);
        return latest.current.start(event);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not load the event."));
  }, [ready]);

  const shownDoc = useRef(docId);
  useEffect(() => {
    if (shownDoc.current === docId) return;
    shownDoc.current = docId;
    const path = window.location.pathname;
    window.history.replaceState(null, "", docId ? `${path}?open=${encodeURIComponent(docId)}` : path);
  }, [docId]);

  const add = async (eventId: string, link: EventDocumentLink) => replace(await linkDocument(eventId, link));

  return {
    kind,
    docId,
    events,
    pending,
    error,
    clearError: () => setError(""),
    setPending,
    add,
    created: replace,
    saved: async (id, name) => {
      const event = pendingRef.current;
      if (!event) return;
      try {
        await add(event.id, { kind, id, name });
        if (pendingRef.current === event) setPending(null);
      } catch (err) {
        const reason = err instanceof Error ? err.message : "";
        setError(`Saved, but it couldn't be added to ${event.name}. Save again to retry. ${reason}`.trim());
      }
    }
  };
}
