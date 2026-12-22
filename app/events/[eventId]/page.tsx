"use client";

import { EditOnly, useAccess } from "@/app/components/CurrentUser";
import type { SavedBy } from "@/types/auth";
import { savedLabel } from "@/lib/format/savedLabel";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { FileText, Plus, Save, Signpost, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { LogoPicker, type LogoPickerItem } from "@/app/components/LogoPicker";
import { Callout, Field, Modal, Section, Toasts } from "@/app/components/ui";
import { useLeaveGuard } from "@/app/components/useLeaveGuard";
import { FunctionSheetEditor, eventDays, type FunctionSheetDraft } from "@/app/events/FunctionSheetEditor";
import {
  DOCUMENT_KINDS,
  deleteEvent,
  documentKind,
  fetchDocuments,
  fetchEvent,
  fetchEvents,
  linkDocument,
  newDocumentHref,
  openDocumentHref,
  saveEventDetails,
  unlinkDocument,
  type SavedDocument
} from "@/lib/events/client";
import { writtenDate } from "@/lib/events/date";
import { eventPlace } from "@/lib/events/place";
import { eventWithNumber } from "@/lib/events/sort";
import { downloadName } from "@/lib/fileNames";
import { signageProfilesOf } from "@/lib/signage/venuePack";
import { MAX_EVENT_NUMBER_CHARS, MAX_EVENT_RECORD_NAME_CHARS, MAX_SIGNAGE_EVENT_DATE_CHARS } from "@/lib/validation/limits";
import { fetchVenues } from "@/lib/venues/client";
import type { EventDocumentKind, EventDocumentLink, EventRecord, Venue } from "@/types";

/** The details as typed: blanks rather than missing values. */
type Draft = FunctionSheetDraft & {
  name: string;
  number: string;
  date: string;
  endDate: string;
  dateText: string;
  clientName: string;
  clientLogoKey: string;
  notes: string;
  venueId: string;
  roomIds: string[];
};

const draftOf = (e: EventRecord): Draft => ({
  name: e.name,
  number: e.number ?? "",
  date: e.date ?? "",
  endDate: e.endDate ?? "",
  dateText: e.dateText ?? "",
  clientName: e.clientName ?? "",
  clientLogoKey: e.clientLogoKey ?? "",
  notes: e.notes ?? "",
  venueId: e.venueId ?? "",
  roomIds: e.roomIds,
  runningOrder: e.runningOrder,
  team: e.team,
  setupNotes: e.setupNotes ?? "",
  cateringNotes: e.cateringNotes ?? "",
  avNotes: e.avNotes ?? "",
  staffingNotes: e.staffingNotes ?? ""
});

/** Only the details that differ, so saving never undoes someone else's change to another one. */
function changesBetween(before: Draft, after: Draft): Partial<Draft> {
  const changed = (Object.keys(after) as Array<keyof Draft>).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  return Object.fromEntries(changed.map((k) => [k, after[k]]));
}

const messageOf = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

export default function EventPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const router = useRouter();
  const [saved, setSaved] = useState<Draft | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [links, setLinks] = useState<EventDocumentLink[]>([]);
  const [venues, setVenues] = useState<Venue[] | null>(null);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [clientLogos, setClientLogos] = useState<LogoPickerItem[]>([]);
  const [logosConfigured, setLogosConfigured] = useState(false);
  /** Each kind's saved documents; a kind is missing until it loads, or if it can't be. */
  const [documents, setDocuments] = useState<Partial<Record<EventDocumentKind, SavedDocument[]>>>({});
  const [picking, setPicking] = useState<EventDocumentKind | null>(null);
  const [pickQuery, setPickQuery] = useState("");
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [printing, setPrinting] = useState(false);
  /** When it was last saved, and by whom. */
  const { canEdit } = useAccess();
  const [stamp, setStamp] = useState<{ at: string; by?: SavedBy } | null>(null);

  useEffect(() => {
    let live = true;
    fetchEvent(eventId)
      .then((event) => {
        if (!live) return;
        setSaved(draftOf(event));
        setDraft(draftOf(event));
        setLinks(event.links);
        setStamp({ at: event.updatedAt, by: event.updatedBy });
      })
      .catch((err: unknown) => live && setLoadError(messageOf(err, "Could not load the event.")));
    fetchVenues()
      .then((list) => live && setVenues(list))
      .catch((err: unknown) => live && setError(messageOf(err, "Could not load venues.")));
    fetchEvents()
      .then((list) => live && setEvents(list))
      .catch(() => undefined);
    void fetch("/api/logos/client")
      .then(async (r) => (r.ok ? ((await r.json()) as { configured?: boolean; items?: LogoPickerItem[] }) : {}))
      .then((data) => {
        if (!live) return;
        setClientLogos(data.items ?? []);
        setLogosConfigured(Boolean(data.configured));
      })
      .catch(() => undefined);
    for (const { kind } of DOCUMENT_KINDS) {
      fetchDocuments(kind)
        .then((list) => live && setDocuments((d) => ({ ...d, [kind]: list })))
        .catch((err: unknown) => live && setError(messageOf(err, "Could not list documents.")));
    }
    return () => {
      live = false;
    };
  }, [eventId]);

  const changes = saved && draft ? changesBetween(saved, draft) : {};
  const dirty = Object.keys(changes).length > 0;

  async function save(): Promise<boolean> {
    if (!draft || !saved || busy) return false;
    if (!draft.name.trim()) {
      setError("Give the event a name.");
      return false;
    }
    setBusy(true);
    setError("");
    setNotice("");
    const sent = draft;
    try {
      const stored = await saveEventDetails(eventId, changesBetween(saved, sent));
      setStamp({ at: stored.updatedAt, by: stored.updatedBy });
      const next = draftOf(stored);
      // Anything typed while it was saving stays, as an unsaved change.
      if (draftRef.current === sent) {
        setSaved(next);
        setDraft(next);
      } else {
        setSaved(sent);
      }
      setNotice("Saved.");
      return true;
    } catch (err) {
      setError(messageOf(err, "Could not save the event."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  // Following a link out (including New floorplan and the rest) saves first, so documents start with what's on the page.
  useLeaveGuard(dirty, "Save your changes to this event and carry on?", { busy, save });
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const place = useMemo(() => (draft && venues ? eventPlace(draft, venues) : null), [draft, venues]);
  const packs = useMemo(() => {
    if (!place) return [];
    const wanted = new Set(place.rooms.map((r) => r.id));
    return signageProfilesOf(place.venue).filter((p) => !p.roomId || wanted.has(p.roomId));
  }, [place]);

  if (loadError) {
    return (
      <main className="page">
        <Callout tone="error">{loadError}</Callout>
        <p>
          <Link className="text-link" href="/events">
            Back to events
          </Link>
        </p>
      </main>
    );
  }
  if (!draft) {
    return (
      <main className="page">
        <p className="text-muted">Loading…</p>
      </main>
    );
  }

  const set = (patch: Partial<Draft>) => {
    setNotice("");
    setDraft((d) => (d ? { ...d, ...patch } : d));
  };
  /** Rooms are always set together with the venue they're in now, which a merge may have changed. */
  const setRooms = (roomIds: string[]) => place && set({ venueId: place.venue.id, roomIds });

  async function changeLinks(change: () => Promise<EventRecord>) {
    setLinkBusy(true);
    setError("");
    try {
      setLinks((await change()).links);
    } catch (err) {
      setError(messageOf(err, "Could not change the event's documents."));
    } finally {
      setLinkBusy(false);
    }
  }

  async function remove() {
    const kept = links.length ? ` Its ${links.length === 1 ? "document is" : `${links.length} documents are`} kept.` : "";
    if (!window.confirm(`Delete ${saved?.name ?? "this event"}?${kept} This can't be undone.`)) return;
    setBusy(true);
    try {
      await deleteEvent(eventId);
      router.push("/events");
    } catch (err) {
      setError(messageOf(err, "Could not delete the event."));
      setBusy(false);
    }
  }

  /** Saves first, so the sheet prints what's on the page. */
  async function printSheet() {
    if (dirty && !(await save())) return;
    setPrinting(true);
    setError("");
    try {
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/function-sheet`);
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't make the function sheet.");
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `${downloadName(draft?.name ?? "", "Event")} - function sheet.pdf`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setError(messageOf(err, "Couldn't make the function sheet."));
    } finally {
      setPrinting(false);
    }
  }

  const clash = eventWithNumber(events, draft.number, eventId);
  const written = writtenDate(draft.date, draft.endDate);
  const signsHref = (query: string) => `/signage?event=${encodeURIComponent(eventId)}${query}`;
  const pickable = (picking ? (documents[picking] ?? []) : []).filter((d) => d.name.toLowerCase().includes(pickQuery.trim().toLowerCase()));
  const isLinked = (kind: EventDocumentKind, id: string) => links.some((l) => l.kind === kind && l.id === id);

  return (
    <main className="page page--wide">
      <header className="page-header">
        <div className="page-header-text">
          <p className="field-hint" style={{ margin: 0 }}>
            <Link className="text-link" href="/events">
              Events
            </Link>
          </p>
          <h1>{draft.name.trim() || "Unnamed event"}</h1>
          <p>{[draft.number.trim(), draft.dateText.trim() || written].filter(Boolean).join(" · ") || "No date yet"}</p>
          {stamp && Date.parse(stamp.at) > 0 ? <p className="text-muted text-sm">Last saved {savedLabel(stamp.at, stamp.by)}</p> : null}
        </div>
        <div className="page-header-actions">
          {dirty ? <span className="text-muted">Unsaved changes</span> : notice ? <span className="text-muted">{notice}</span> : null}
          <EditOnly>
            <button type="button" className="btn-primary" disabled={busy || !dirty} onClick={() => void save()}>
              <Save size={15} aria-hidden /> {busy ? "Saving…" : "Save event"}
            </button>
          </EditOnly>
        </div>
      </header>

      <div className="venue-layout">
        <div className="stack">
          <Section title="Details" description="Copied into documents you start from here. Only the name is required.">
            <fieldset className="fieldset-plain" disabled={!canEdit}>
            <div className="form-grid">
              <Field label="Event name" className="span-all">
                <input value={draft.name} maxLength={MAX_EVENT_RECORD_NAME_CHARS} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label="Event number" hint={clash ? `Already used by ${clash.name}.` : "Your booking system's reference."}>
                <input value={draft.number} maxLength={MAX_EVENT_NUMBER_CHARS} onChange={(e) => set({ number: e.target.value })} />
              </Field>
              <Field label="Client">
                <input value={draft.clientName} maxLength={200} onChange={(e) => set({ clientName: e.target.value })} />
              </Field>
              <Field label="Date">
                <input type="date" value={draft.date} onChange={(e) => set({ date: e.target.value })} />
              </Field>
              <Field
                label={<>Last day <span className="optional">(if several)</span></>}
                hint={draft.date && draft.endDate && draft.endDate < draft.date ? "This is before the first day, so it's ignored." : undefined}
              >
                <input type="date" min={draft.date || undefined} value={draft.endDate} onChange={(e) => set({ endDate: e.target.value })} />
              </Field>
              <Field
                label={<>Date as printed <span className="optional">(optional)</span></>}
                hint="Leave blank to print the date written out."
                className="span-all"
              >
                <input
                  value={draft.dateText}
                  maxLength={MAX_SIGNAGE_EVENT_DATE_CHARS}
                  placeholder={written || "e.g. Saturday 20 June 2026"}
                  onChange={(e) => set({ dateText: e.target.value })}
                />
              </Field>
              <div className="span-all" style={{ maxWidth: 360 }}>
                <LogoPicker
                  title="Client logo"
                  items={clientLogos}
                  value={draft.clientLogoKey}
                  onChange={(clientLogoKey) => set({ clientLogoKey })}
                  emptyOption={{ label: "None", value: "" }}
                  disabled={!logosConfigured}
                />
              </div>
              <Field label="Notes" hint="For your team. Not printed." className="span-all">
                <textarea rows={4} value={draft.notes} maxLength={10_000} onChange={(e) => set({ notes: e.target.value })} />
              </Field>
            </div>
            </fieldset>
          </Section>
        </div>

        <div className="stack">
          <Section
            title="Place"
            actions={
              place ? (
                <Link className="btn btn-sm" href={`/venues/${encodeURIComponent(place.venue.id)}`}>
                  Open venue
                </Link>
              ) : null
            }
          >
            <fieldset className="fieldset-plain" disabled={!canEdit}>
            <div className="form-grid">
              <Field label="Venue">
                <select value={place?.venue.id ?? ""} disabled={!venues} onChange={(e) => set({ venueId: e.target.value, roomIds: [] })}>
                  <option value="">None</option>
                  {(venues ?? []).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </Field>
              {place?.venue.rooms.length ? (
                <Field label="Rooms" as="div">
                  <select
                    value=""
                    aria-label="Add a room"
                    onChange={(e) => e.target.value && setRooms([...place.rooms.map((r) => r.id), e.target.value])}
                  >
                    <option value="">Add a room…</option>
                    {place.venue.rooms
                      .filter((r) => !place.rooms.includes(r))
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                  </select>
                  {place.rooms.length ? (
                    <span className="row">
                      {place.rooms.map((room) => (
                        <span key={room.id} className="badge event-room">
                          {room.name}
                          <button
                            type="button"
                            className="icon-btn icon-btn--sm"
                            aria-label={`Remove ${room.name}`}
                            onClick={() => setRooms(place.rooms.filter((r) => r !== room).map((r) => r.id))}
                          >
                            <X size={12} />
                          </button>
                        </span>
                      ))}
                    </span>
                  ) : null}
                </Field>
              ) : null}
            </div>
            </fieldset>
            {venues && draft.venueId && !place ? (
              <Callout tone="warning">The venue chosen for this event has been deleted. Choose another.</Callout>
            ) : null}
          </Section>

          <Section title="Documents" description="New ones start with this event's details. Removing one here doesn't delete it.">
            <div className="stack">
              {DOCUMENT_KINDS.map(({ kind, plural, singular }) => {
                const list = documents[kind];
                const mine = links.filter((l) => l.kind === kind);
                return (
                  <div key={kind} className="stack stack--sm">
                    <div className="row row--between">
                      <strong className="field-label">{plural}</strong>
                      {canEdit ? (
                      <span className="row">
                        <button
                          type="button"
                          className="btn-sm btn-ghost"
                          disabled={!list}
                          aria-label={`Add an existing ${singular}`}
                          onClick={() => {
                            setPickQuery("");
                            setPicking(kind);
                          }}
                        >
                          Add existing
                        </button>
                        <Link className="btn btn-sm" href={newDocumentHref(kind, eventId)} aria-label={`New ${singular}`}>
                          <Plus size={14} aria-hidden /> New
                        </Link>
                      </span>
                      ) : null}
                    </div>
                    {mine.length ? (
                      <ul className="list">
                        {mine.map((link) => {
                          const doc = list?.find((d) => d.id === link.id);
                          const gone = Boolean(list) && !doc;
                          const name = doc?.name ?? link.name;
                          return (
                            <li key={link.id} className="list-item">
                              <div className="list-item-main">
                                {gone ? (
                                  <span className="list-item-title text-muted">{name}</span>
                                ) : (
                                  <Link className="list-item-title" href={openDocumentHref(link)}>
                                    {name}
                                  </Link>
                                )}
                                <span className="list-item-meta">
                                  {gone
                                    ? "This has been deleted."
                                    : doc
                                      ? `Saved ${savedLabel(doc.savedAt, doc.savedBy)}`
                                      : " "}
                                </span>
                              </div>
                              {canEdit ? (
                              <button
                                type="button"
                                className="icon-btn icon-btn--sm"
                                title="Remove from this event"
                                aria-label={`Remove ${name} from this event`}
                                disabled={linkBusy}
                                onClick={() => void changeLinks(() => unlinkDocument(eventId, link))}
                              >
                                <X size={14} />
                              </button>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="field-hint" style={{ margin: 0 }}>
                        None yet.
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </Section>

          <Section title="Signs" description="Opens Event signage with this event's name, date and client logo filled in.">
            <div className="stack stack--sm">
              {packs.map((pack) => (
                <div key={pack.id} className="row row--between">
                  <span>{pack.roomName ?? `${pack.venueName} (whole venue)`}</span>
                  <Link className="btn btn-sm" href={signsHref(`&venue=${encodeURIComponent(pack.id)}`)}>
                    <Signpost size={14} aria-hidden /> Print sign pack
                  </Link>
                </div>
              ))}
              {!packs.length ? (
                <p className="field-hint" style={{ margin: 0 }}>
                  {place
                    ? `No sign pack is set up for ${place.venue.name}${place.rooms.length ? " or these rooms" : ". Its rooms may have one: add them above"}.`
                    : "Choose a venue to print its sign pack."}
                </p>
              ) : null}
              <div className="row row--between">
                <strong className="field-label">One-off sign</strong>
                <Link className="btn btn-sm" href={signsHref("&tab=single")}>
                  Make a sign
                </Link>
              </div>
            </div>
          </Section>
        </div>
      </div>

      <div className="stack" style={{ marginTop: 16 }}>
        <Section
          title="Function sheet"
          description="Printed with the guest numbers, dietary needs, menus, venue details and floorplans from this event's documents."
          actions={
            <button type="button" className="btn btn-sm" disabled={busy || printing} onClick={() => void printSheet()}>
              <FileText size={14} aria-hidden /> {printing ? "Making…" : dirty ? "Save and print" : "Print function sheet"}
            </button>
          }
        >
          <fieldset className="fieldset-plain" disabled={!canEdit}>
            <FunctionSheetEditor value={draft} onChange={set} rooms={place?.rooms ?? []} days={eventDays(draft.date, draft.endDate)} />
          </fieldset>
        </Section>
        <EditOnly>
          <div className="row row--end">
            <button type="button" className="btn-ghost btn-danger btn-sm" disabled={busy} onClick={() => void remove()}>
              <Trash2 size={14} aria-hidden /> Delete event
            </button>
          </div>
        </EditOnly>
      </div>

      {picking ? (
        <Modal
          title={`Add an existing ${documentKind(picking).singular}`}
          onClose={() => setPicking(null)}
          footer={
            <button type="button" className="btn-primary" onClick={() => setPicking(null)}>
              Done
            </button>
          }
        >
          <div className="stack">
            {(documents[picking]?.length ?? 0) > 5 ? (
              <input
                type="search"
                autoFocus
                value={pickQuery}
                placeholder="Search by name"
                aria-label="Search by name"
                onChange={(e) => setPickQuery(e.target.value)}
              />
            ) : null}
            {pickable.length ? (
              <ul className="list">
                {pickable.map((doc) => (
                  <li key={doc.id} className="list-item">
                    <div className="list-item-main">
                      <span className="list-item-title">{doc.name}</span>
                      <span className="list-item-meta">
                        Saved {savedLabel(doc.savedAt, doc.savedBy)}
                      </span>
                    </div>
                    {isLinked(picking, doc.id) ? (
                      <span className="badge badge--success">Added</span>
                    ) : (
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={linkBusy}
                        aria-label={`Add ${doc.name}`}
                        onClick={() => void changeLinks(() => linkDocument(eventId, { kind: picking, id: doc.id, name: doc.name }))}
                      >
                        Add
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted" style={{ margin: 0 }}>
                {pickQuery.trim() ? `Nothing matches “${pickQuery.trim()}”.` : `No saved ${documentKind(picking).plural.toLowerCase()} yet.`}
              </p>
            )}
          </div>
        </Modal>
      ) : null}

      <Toasts>
        {error ? (
          <Callout tone="error" onDismiss={() => setError("")}>
            {error}
          </Callout>
        ) : null}
      </Toasts>
    </main>
  );
}
