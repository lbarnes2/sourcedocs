"use client";

import { useAccess } from "@/app/components/CurrentUser";
import Link from "next/link";
import { CalendarDays } from "lucide-react";
import { useState } from "react";
import { Callout, Modal, Segmented, Toasts } from "@/app/components/ui";
import { NewEventFields, type NewEventDraft } from "@/app/events/NewEventFields";
import type { EventLink } from "@/app/events/useEventLink";
import { createEvent } from "@/lib/events/client";
import { eventDateText, todayIso, writtenDate } from "@/lib/events/date";
import { eventMatches, sortEvents } from "@/lib/events/sort";
import type { EventDetails, EventDocumentLink, EventRecord } from "@/types";

/** What a new event can take from the open document. */
export type EventFromDocument = Partial<EventDetails> & {
  /** Other documents that go with it (a floorplan's guest list). */
  links?: EventDocumentLink[];
};

/**
 * The line under a tool's header saying which events the open document is part of, and the dialog to add
 * it to one or make an event from it. A document that isn't saved yet is added when it is.
 */
export function EventBar({ link, docName, details }: { link: EventLink; docName: string; details: () => EventFromDocument }) {
  const { canEdit } = useAccess();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [draft, setDraft] = useState<NewEventDraft>({ name: "", number: "", date: "" });
  const [from, setFrom] = useState<EventFromDocument>({});
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const { events, pending, docId, kind } = link;
  const errors = link.error ? (
    <Toasts>
      <Callout tone="error" onDismiss={link.clearError}>
        {link.error}
      </Callout>
    </Toasts>
  ) : null;
  // The line's space is kept while the events load, so the page below doesn't jump as it arrives.
  if (!events) {
    return (
      errors ?? (
        <div className="event-bar" aria-hidden="true">
          <span>&nbsp;</span>
        </div>
      )
    );
  }

  const partOf = docId ? events.filter((e) => e.links.some((l) => l.kind === kind && l.id === docId)) : [];
  const others = events.filter((e) => !partOf.includes(e) && e.id !== pending?.id && eventMatches(e, query));
  const { upcoming, past } = sortEvents(others, todayIso());
  const choices = [...upcoming, ...past];

  function show() {
    const found = details();
    setFrom(found);
    setDraft({ name: found.name?.slice(0, 200) ?? "", number: found.number ?? "", date: found.date ?? "" });
    setMode(events!.length ? "existing" : "new");
    setQuery("");
    setError("");
    setOpen(true);
  }

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add it to the event.");
    } finally {
      setBusy(false);
    }
  }

  const choose = (event: EventRecord) =>
    run(async () => {
      if (docId) await link.add(event.id, { kind, id: docId, name: docName });
      else link.setPending(event);
    });

  const create = () =>
    run(async () => {
      if (!draft.name.trim()) return;
      // The document's own wording is kept only where it says something the date alone wouldn't.
      const typed = from.dateText?.trim();
      const dateText = typed && typed !== writtenDate(draft.date) ? typed : undefined;
      const event = await createEvent({
        ...from,
        ...draft,
        name: draft.name.trim(),
        dateText,
        links: [...(docId ? [{ kind, id: docId, name: docName }] : []), ...(from.links ?? [])]
      });
      link.created(event);
      if (!docId) link.setPending(event);
    });

  const nameOf = (event: EventRecord) => (
    <Link key={event.id} className="text-link" href={`/events/${encodeURIComponent(event.id)}`}>
      {event.name}
      {event.number ? ` (${event.number})` : ""}
    </Link>
  );
  const extras = [
    from.clientName || from.clientLogoKey ? "client" : "",
    from.venueId ? "venue and rooms" : "",
    from.links?.length ? `guest list (${from.links.map((l) => l.name).join(", ")})` : ""
  ].filter(Boolean);

  return (
    <div className="event-bar">
      <CalendarDays size={14} aria-hidden />
      {pending ? (
        <>
          <span>
            {docId ? "Will be added to" : "For"} {nameOf(pending)}. It&apos;s added to the event when you save.
          </span>
          <button type="button" className="text-button" onClick={() => link.setPending(null)}>
            Don&apos;t add
          </button>
        </>
      ) : (
        <>
          <span>
            {partOf.length
              ? partOf.map((e, i) => (
                  <span key={e.id}>
                    {i ? ", " : "Part of "}
                    {nameOf(e)}
                  </span>
                ))
              : "Not part of an event."}
          </span>
          {canEdit ? (
            <button type="button" className="text-button" onClick={show}>
              {partOf.length ? "Add to another" : "Add to an event"}
            </button>
          ) : null}
        </>
      )}

      {open ? (
        <Modal
          title="Add to an event"
          onClose={() => setOpen(false)}
          footer={
            mode === "new" ? (
              <>
                <button type="button" onClick={() => setOpen(false)}>
                  Cancel
                </button>
                <button type="button" className="btn-primary" disabled={busy || !draft.name.trim()} onClick={() => void create()}>
                  Create event
                </button>
              </>
            ) : undefined
          }
        >
          <div className="stack">
            <Segmented
              value={mode}
              aria-label="Which event"
              options={[
                { value: "existing", label: "Existing event" },
                { value: "new", label: "New event" }
              ]}
              onChange={setMode}
            />
            {error ? <Callout tone="error">{error}</Callout> : null}
            {mode === "new" ? (
              <>
                <NewEventFields value={draft} onChange={setDraft} events={events} onSubmit={() => void create()} />
                {extras.length ? (
                  <p className="field-hint" style={{ margin: 0 }}>
                    Also taken from this document: {extras.join(", ")}.
                  </p>
                ) : null}
              </>
            ) : (
              <>
                {events.length > 5 ? (
                  <input
                    type="search"
                    autoFocus
                    value={query}
                    placeholder="Find by name, number or client"
                    aria-label="Find an event"
                    onChange={(e) => setQuery(e.target.value)}
                  />
                ) : null}
                {choices.length ? (
                  <ul className="list">
                    {choices.map((event) => (
                      <li key={event.id} className="list-item">
                        <div className="list-item-main">
                          <span className="list-item-title">{event.name}</span>
                          <span className="list-item-meta">{[event.number, eventDateText(event) || "No date yet"].filter(Boolean).join(" · ")}</span>
                        </div>
                        <button type="button" className="btn-sm" disabled={busy} aria-label={`Add to ${event.name}`} onClick={() => void choose(event)}>
                          Add
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted" style={{ margin: 0 }}>
                    {query.trim() ? `No event matches “${query.trim()}”.` : "There are no other events yet."}
                  </p>
                )}
              </>
            )}
            {!docId ? (
              <p className="field-hint" style={{ margin: 0 }}>
                This hasn&apos;t been saved yet, so it&apos;s added to the event when you save it.
              </p>
            ) : null}
          </div>
        </Modal>
      ) : null}
      {errors}
    </div>
  );
}
