"use client";

import { EditOnly } from "@/app/components/CurrentUser";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarDays, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Callout, Modal, PageHeader, Section, Toasts } from "@/app/components/ui";
import { NewEventFields, type NewEventDraft } from "@/app/events/NewEventFields";
import { createEvent, fetchEvents } from "@/lib/events/client";
import { eventDateText, todayIso } from "@/lib/events/date";
import { eventPlace } from "@/lib/events/place";
import { eventMatches, sortEvents } from "@/lib/events/sort";
import { fetchVenues } from "@/lib/venues/client";
import type { EventRecord, Venue } from "@/types";

const BLANK: NewEventDraft = { name: "", number: "", date: "" };

export default function EventsPage() {
  const router = useRouter();
  const [events, setEvents] = useState<EventRecord[] | null>(null);
  const [venues, setVenues] = useState<Venue[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<NewEventDraft | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchEvents()
      .then(setEvents)
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Could not load events.");
        setLoadFailed(true);
      });
    // Only for showing where each event is.
    fetchVenues()
      .then(setVenues)
      .catch(() => undefined);
  }, []);

  const placeText = useMemo(() => {
    const map = new Map<string, string>();
    for (const event of events ?? []) {
      const place = eventPlace(event, venues);
      if (place) map.set(event.id, [place.venue.name, place.rooms.map((r) => r.name).join(", ")].filter(Boolean).join(" › "));
    }
    return map;
  }, [events, venues]);

  const { upcoming, past } = useMemo(
    () => sortEvents((events ?? []).filter((e) => eventMatches(e, query, placeText.get(e.id))), todayIso()),
    [events, query, placeText]
  );

  async function add() {
    if (!adding?.name.trim() || busy) return;
    setBusy(true);
    try {
      const event = await createEvent(adding);
      router.push(`/events/${encodeURIComponent(event.id)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the event.");
      setBusy(false);
    }
  }

  const list = (items: EventRecord[]) => (
    <ul className="list">
      {items.map((event) => (
        <li key={event.id} className="list-item event-row">
          <Link href={`/events/${encodeURIComponent(event.id)}`} className="event-row-link">
            <span className="list-item-main">
              <span className="list-item-title">{event.name}</span>
              <span className="list-item-meta">
                {[eventDateText(event) || "No date yet", placeText.get(event.id), event.clientName].filter(Boolean).join(" · ")}
              </span>
            </span>
            {event.number ? <span className="badge">{event.number}</span> : null}
            <span className="list-item-meta event-row-count">
              {event.links.length ? `${event.links.length} document${event.links.length === 1 ? "" : "s"}` : "No documents"}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );

  return (
    <main className="page">
      <PageHeader
        title="Events"
        description="Keep an event's details, venue and documents together. Start here, or add documents you've already made."
        actions={
          <EditOnly>
            <button type="button" className="btn-primary" onClick={() => setAdding(BLANK)}>
              <Plus size={15} aria-hidden /> New event
            </button>
          </EditOnly>
        }
      />

      {loadFailed ? (
        <Callout tone="error">Events couldn&apos;t be loaded. Reload the page to try again.</Callout>
      ) : events == null ? (
        <p className="text-muted">Loading…</p>
      ) : events.length === 0 ? (
        <Section>
          <div className="empty-state">
            <span className="empty-state-icon">
              <CalendarDays size={20} aria-hidden />
            </span>
            <div>
              <strong>No events yet</strong>
              <div>
                Add an event to start its documents with the name, date and venue filled in. Or open something you&apos;ve
                saved, such as a floorplan, and choose Add to an event.
              </div>
            </div>
            <EditOnly>
              <button type="button" className="btn-primary" onClick={() => setAdding(BLANK)}>
                <Plus size={16} aria-hidden /> New event
              </button>
            </EditOnly>
          </div>
        </Section>
      ) : (
        <div className="stack">
          {events.length > 6 ? (
            <input
              type="search"
              className="venue-search"
              placeholder="Find by name, number, client or venue"
              aria-label="Find an event"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          ) : null}
          {upcoming.length ? <Section title="Coming up">{list(upcoming)}</Section> : null}
          {past.length ? (
            // A search opens the past events too, so a match there isn't missed.
            <Section
              key={query.trim() ? "searching" : "browsing"}
              title="Past"
              collapsible
              defaultOpen={Boolean(query.trim()) || !upcoming.length}
              summary={`${past.length} event${past.length === 1 ? "" : "s"}`}
            >
              {list(past)}
            </Section>
          ) : null}
          {!upcoming.length && !past.length ? <p className="text-muted">No event matches “{query.trim()}”.</p> : null}
        </div>
      )}

      {adding ? (
        <Modal
          title="New event"
          onClose={() => setAdding(null)}
          footer={
            <>
              <button type="button" onClick={() => setAdding(null)}>
                Cancel
              </button>
              <button type="button" className="btn-primary" disabled={busy || !adding.name.trim()} onClick={() => void add()}>
                Add event
              </button>
            </>
          }
        >
          <NewEventFields value={adding} onChange={setAdding} events={events ?? []} onSubmit={() => void add()} />
        </Modal>
      ) : null}

      <Toasts>
        {error && !loadFailed ? (
          <Callout tone="error" onDismiss={() => setError("")}>
            {error}
          </Callout>
        ) : null}
      </Toasts>
    </main>
  );
}
