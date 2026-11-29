"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Copy, LayoutGrid, Plus, Printer, Save, Signpost, Trash2 } from "lucide-react";
import { type MouseEvent, useEffect, useMemo, useState } from "react";
import { LogoPicker, type LogoPickerItem } from "@/app/components/LogoPicker";
import { Callout, Field, Section, Toasts } from "@/app/components/ui";
import { RoomThumb, templateSizeText } from "@/app/floorplans/RoomThumb";
import { SignPackEditor, newSignagePack } from "@/app/signage/SignPackEditor";
import { templateOf } from "@/lib/floorplans/venueRooms";
import { readResponseError } from "@/lib/http/readError";
import {
  ROOM_FIELD_SUGGESTIONS,
  VENUE_FIELD_SUGGESTIONS,
  deleteVenue,
  fetchVenue,
  fetchVenues,
  fieldLabelSuggestions,
  saveVenueDetails
} from "@/lib/venues/client";
import type { Venue, VenueDetailsUpdate, VenueField, VenueRoomDetails, VenueSignagePack } from "@/types";
import { VenueFieldsEditor } from "../VenueFieldsEditor";

type RoomDraft = VenueRoomDetails & { copyOf?: string };
type Draft = Omit<VenueDetailsUpdate, "rooms"> & { rooms: RoomDraft[] };

/** The editable part of a venue, in a fixed shape so drafts compare reliably. */
function draftOf(v: Venue): Draft {
  return {
    name: v.name,
    logoKey: v.logoKey ?? null,
    address: v.address ?? "",
    phone: v.phone ?? "",
    email: v.email ?? "",
    website: v.website ?? "",
    notes: v.notes ?? "",
    fields: v.fields,
    rooms: v.rooms.map((r) => ({ id: r.id, name: r.name, notes: r.notes ?? "", fields: r.fields }))
  };
}

const json = (value: unknown) => JSON.stringify(value ?? null);

function websiteHref(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

/** One venue: its details and custom fields, its rooms, and each tool's section (sign pack, floor plans). */
export default function VenueDetailPage() {
  const { venueId } = useParams<{ venueId: string }>();
  const router = useRouter();

  const [venue, setVenue] = useState<Venue | null>(null);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pack, setPack] = useState<VenueSignagePack | null>(null);
  const [others, setOthers] = useState<Venue[]>([]);
  const [venueLogos, setVenueLogos] = useState<LogoPickerItem[]>([]);
  const [clientLogos, setClientLogos] = useState<LogoPickerItem[]>([]);
  const [logosConfigured, setLogosConfigured] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function adopt(v: Venue) {
    setVenue(v);
    setDraft(draftOf(v));
    setPack(v.signage ?? null);
  }

  useEffect(() => {
    let cancelled = false;
    fetchVenue(venueId)
      .then((v) => {
        if (cancelled) return;
        adopt(v);
        // Links to a section (e.g. #sign-pack from the Signage page) land once the page has content.
        if (window.location.hash) {
          requestAnimationFrame(() => document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: "start" }));
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Could not load the venue.");
      });
    fetchVenues()
      .then((list) => !cancelled && setOthers(list.filter((v) => v.id !== venueId)))
      .catch(() => undefined);
    void Promise.all([fetch("/api/logos/venue"), fetch("/api/logos/client")])
      .then(async ([vr, cr]) => {
        const vj = vr.ok ? await vr.json() : { configured: false, items: [] };
        const cj = cr.ok ? await cr.json() : { configured: false, items: [] };
        if (cancelled) return;
        setVenueLogos(vj.items ?? []);
        setClientLogos(cj.items ?? []);
        setLogosConfigured(Boolean(vj.configured));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [venueId]);

  const detailsDirty = Boolean(venue && draft && json(draft) !== json(draftOf(venue)));
  const packDirty = Boolean(venue && json(pack) !== json(venue.signage ?? null));
  const dirty = detailsDirty || packDirty;

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const venueSuggestions = useMemo(
    () => fieldLabelSuggestions(others.flatMap((v) => v.fields.map((f) => f.label)), VENUE_FIELD_SUGGESTIONS, draft?.fields.map((f) => f.label) ?? []),
    [others, draft?.fields]
  );
  const usedRoomLabels = useMemo(
    () => [...others, ...(venue ? [venue] : [])].flatMap((v) => v.rooms.flatMap((r) => r.fields.map((f) => f.label))),
    [others, venue]
  );

  /** Save whatever changed. Returns the saved venue, or null if saving failed. */
  async function save(): Promise<Venue | null> {
    if (!venue || !draft) return null;
    if (!draft.name.trim()) {
      setError("Give the venue a name.");
      return null;
    }
    if (draft.rooms.some((r) => !r.name.trim())) {
      setError("Give every room a name.");
      return null;
    }
    setBusy(true);
    setError("");
    try {
      let saved = venue;
      if (detailsDirty) saved = await saveVenueDetails(venue.id, draft);
      if (packDirty) {
        const res = await fetch(`/api/signage/venues/${encodeURIComponent(venue.id)}`, {
          method: pack ? "PUT" : "DELETE",
          headers: { "Content-Type": "application/json" },
          ...(pack ? { body: JSON.stringify(pack) } : {})
        });
        if (!res.ok) throw new Error(await readResponseError(res, "Could not save the sign pack."));
        saved = ((await res.json()) as { venue: Venue }).venue;
      }
      adopt(saved);
      setNotice("Saved.");
      return saved;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the venue.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!venue) return;
    const plans = venue.rooms.filter((r) => r.floorplan).length;
    const parts = [
      venue.rooms.length ? `${venue.rooms.length} room${venue.rooms.length === 1 ? "" : "s"}` : "",
      plans ? `${plans} floor plan${plans === 1 ? "" : "s"}` : "",
      venue.signage ? "its sign pack" : ""
    ].filter(Boolean);
    const what = parts.length ? ` with ${parts.join(", ").replace(/, ([^,]*)$/, " and $1")}` : "";
    if (!window.confirm(`Delete ${venue.name}${what}? Plans already made from its rooms keep their copy. This can't be undone.`)) return;
    setBusy(true);
    try {
      await deleteVenue(venue.id);
      router.push("/venues");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the venue.");
      setBusy(false);
    }
  }

  /**
   * Leaving for another page saves first (after asking), so nothing is lost and a new room exists before
   * its floor plan is drawn.
   */
  async function leaveTo(href: string, mustSave = false) {
    if (dirty || mustSave) {
      if (!mustSave && !window.confirm("Save your changes to this venue and carry on?")) return;
      if (!(await save())) return;
    }
    router.push(href);
  }

  function guardedLink(href: string) {
    return (e: MouseEvent<HTMLAnchorElement>) => {
      if (!dirty || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      void leaveTo(href);
    };
  }

  if (loadError) {
    return (
      <main className="page">
        <Callout tone="error">{loadError}</Callout>
        <p>
          <Link className="text-link" href="/venues">
            Back to venues
          </Link>
        </p>
      </main>
    );
  }
  if (!venue || !draft) {
    return (
      <main className="page">
        <p className="text-muted">Loading…</p>
      </main>
    );
  }

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const setRoom = (id: string, patch: Partial<RoomDraft>) =>
    setDraft((d) => (d ? { ...d, rooms: d.rooms.map((r) => (r.id === id ? { ...r, ...patch } : r)) } : d));
  const setFields = (fields: VenueField[]) => set({ fields });

  function addRoom() {
    set({ rooms: [...draft!.rooms, { id: crypto.randomUUID(), name: "", notes: "", fields: [] }] });
  }

  function duplicateRoom(room: RoomDraft) {
    const source = room.copyOf ?? room.id;
    const at = draft!.rooms.findIndex((r) => r.id === room.id);
    const copy: RoomDraft = { ...room, id: crypto.randomUUID(), name: `${room.name} (copy)`, fields: room.fields.map((f) => ({ ...f, id: crypto.randomUUID() })), copyOf: source };
    set({ rooms: [...draft!.rooms.slice(0, at + 1), copy, ...draft!.rooms.slice(at + 1)] });
  }

  function deleteRoom(room: RoomDraft) {
    const stored = venue!.rooms.find((r) => r.id === room.id);
    const hasPlan = Boolean(stored?.floorplan);
    if (stored && !window.confirm(`Remove ${room.name || "this room"}${hasPlan ? " and its floor plan" : ""}? Plans already made from it keep their copy. It goes when you save.`)) return;
    set({ rooms: draft!.rooms.filter((r) => r.id !== room.id) });
  }

  const planHref = (roomId: string) => `/floorplans/rooms/${encodeURIComponent(venue.id)}/${encodeURIComponent(roomId)}`;

  return (
    <main className="page page--wide venue-page">
      <header className="page-header">
        <div className="page-header-text">
          <p className="field-hint" style={{ margin: 0 }}>
            <Link className="text-link" href="/venues" onClick={guardedLink("/venues")}>
              Venues
            </Link>
          </p>
          <h1>{draft.name.trim() || "Untitled venue"}</h1>
        </div>
        <div className="page-header-actions">
          <Link href="/venues" className="btn" onClick={guardedLink("/venues")}>
            <ArrowLeft size={15} aria-hidden /> Venues
          </Link>
          <button type="button" className="btn-primary" disabled={busy || !dirty} onClick={() => void save()}>
            <Save size={15} aria-hidden /> {busy ? "Saving…" : dirty ? "Save venue" : "Saved"}
          </button>
        </div>
      </header>

      <div className="venue-layout">
        <div className="stack">
          <Section title="Details" description="Nothing here is required apart from the name.">
            <div className="form-grid">
              <Field label="Venue name" className="span-all">
                <input value={draft.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label="Address" className="span-all">
                <textarea rows={3} value={draft.address ?? ""} maxLength={1000} onChange={(e) => set({ address: e.target.value })} />
              </Field>
              <Field label="Phone">
                <input type="tel" value={draft.phone ?? ""} maxLength={100} onChange={(e) => set({ phone: e.target.value })} />
              </Field>
              <Field label="Email">
                <input type="email" value={draft.email ?? ""} maxLength={200} onChange={(e) => set({ email: e.target.value })} />
              </Field>
              <Field
                label="Website"
                className="span-all"
                hint={
                  draft.website?.trim() ? (
                    <a className="text-link" href={websiteHref(draft.website.trim())} target="_blank" rel="noreferrer noopener">
                      Open website
                    </a>
                  ) : undefined
                }
              >
                <input type="url" value={draft.website ?? ""} maxLength={500} placeholder="e.g. hartwellhouse.com" onChange={(e) => set({ website: e.target.value })} />
              </Field>
              <div className="span-all" style={{ maxWidth: 360 }}>
                <LogoPicker
                  title="Venue logo"
                  items={venueLogos}
                  value={draft.logoKey ?? ""}
                  onChange={(key) => set({ logoKey: key || null })}
                  emptyOption={{ label: "No venue logo", value: "" }}
                  disabled={!logosConfigured || busy}
                />
                <span className="field-hint">Used on this venue&apos;s sign packs and on plans made from its rooms.</span>
              </div>
              <Field label="Notes" className="span-all">
                <textarea rows={4} value={draft.notes ?? ""} maxLength={10000} onChange={(e) => set({ notes: e.target.value })} />
              </Field>
            </div>
          </Section>

          <Section title="More details" description="Anything else worth keeping: fire alarm tests, where the defibrillator is, who to call.">
            <VenueFieldsEditor fields={draft.fields} onChange={setFields} suggestions={venueSuggestions} />
          </Section>
        </div>

        <div className="stack">
          <Section
            title="Rooms"
            description="Each room can have its own notes and details, and a floor plan that plans start from."
            actions={
              <button type="button" className="btn-sm" onClick={addRoom}>
                <Plus size={14} aria-hidden /> Add room
              </button>
            }
          >
            {draft.rooms.length ? (
              <ul className="venue-rooms">
                {draft.rooms.map((room) => {
                  const stored = venue.rooms.find((r) => r.id === (room.copyOf ?? room.id));
                  const template = stored ? templateOf(stored) : null;
                  const saved = venue.rooms.some((r) => r.id === room.id);
                  return (
                    <li key={room.id} className="venue-room">
                      <div className="venue-room-head">
                        <input
                          className="venue-room-name"
                          value={room.name}
                          maxLength={200}
                          placeholder="Room name"
                          aria-label="Room name"
                          autoFocus={!room.name && !saved && !room.copyOf}
                          onChange={(e) => setRoom(room.id, { name: e.target.value })}
                        />
                        <button type="button" className="icon-btn icon-btn--sm" title="Duplicate room" aria-label={`Duplicate ${room.name || "room"}`} onClick={() => duplicateRoom(room)}>
                          <Copy size={14} />
                        </button>
                        <button type="button" className="icon-btn icon-btn--sm btn-danger" title="Remove room" aria-label={`Remove ${room.name || "room"}`} onClick={() => deleteRoom(room)}>
                          <Trash2 size={14} />
                        </button>
                      </div>
                      <div className="venue-room-plan">
                        {template ? (
                          <>
                            <RoomThumb room={template.room} fixtures={template.fixtures} size={72} />
                            <span className="room-card-text">
                              <strong>Floor plan</strong>
                              <span className="field-hint">{templateSizeText(template)}</span>
                              <span className="field-hint">
                                {room.copyOf ? "Copied when you save" : `Version ${template.version}`}
                              </span>
                            </span>
                          </>
                        ) : (
                          <span className="field-hint venue-room-noplan">
                            <LayoutGrid size={14} aria-hidden /> No floor plan yet
                          </span>
                        )}
                        {!room.copyOf ? (
                          <button
                            type="button"
                            className="btn-sm venue-room-plan-btn"
                            disabled={busy || !room.name.trim()}
                            title={room.name.trim() ? undefined : "Name the room first"}
                            onClick={() => void leaveTo(planHref(room.id), !saved)}
                          >
                            {template ? "Edit floor plan" : "Draw floor plan"}
                          </button>
                        ) : null}
                      </div>
                      <Field label={<>Notes <span className="optional">(optional)</span></>}>
                        <textarea rows={2} value={room.notes ?? ""} maxLength={5000} onChange={(e) => setRoom(room.id, { notes: e.target.value })} />
                      </Field>
                      <VenueFieldsEditor
                        fields={room.fields}
                        onChange={(fields) => setRoom(room.id, { fields })}
                        suggestions={fieldLabelSuggestions(usedRoomLabels, ROOM_FIELD_SUGGESTIONS, room.fields.map((f) => f.label))}
                        addLabel="Add a room detail"
                      />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-muted" style={{ margin: 0 }}>
                No rooms yet. Add the rooms you use here to keep their details and draw their floor plans.
              </p>
            )}
          </Section>

          <Section
            id="sign-pack"
            title="Sign pack"
            description="The directional signs this venue needs for every event, printed from Signage."
            actions={
              pack && venue.signage && !packDirty ? (
                <Link className="btn btn-sm" href={`/signage?venue=${encodeURIComponent(venue.id)}`}>
                  <Printer size={14} aria-hidden /> Print
                </Link>
              ) : null
            }
          >
            {pack ? (
              <div className="stack">
                <SignPackEditor pack={pack} onChange={(fn) => setPack((p) => (p ? fn(p) : p))} clientLogos={clientLogos} logosConfigured={logosConfigured} busy={busy} />
                <div className="row row--end">
                  <button
                    type="button"
                    className="btn-ghost btn-danger btn-sm"
                    onClick={() => {
                      if (!venue.signage || window.confirm("Remove this venue's sign pack? It goes when you save.")) setPack(null);
                    }}
                  >
                    <Trash2 size={14} aria-hidden /> Remove sign pack
                  </button>
                </div>
              </div>
            ) : (
              <div className="row">
                <button type="button" className="btn-sm" onClick={() => setPack(venue.signage ?? newSignagePack(draft.name))}>
                  <Signpost size={14} aria-hidden /> Set up a sign pack
                </button>
              </div>
            )}
          </Section>

          <div className="row row--end">
            <button type="button" className="btn-ghost btn-danger btn-sm" disabled={busy} onClick={() => void remove()}>
              <Trash2 size={14} aria-hidden /> Delete venue
            </button>
          </div>
        </div>
      </div>

      <Toasts>
        {error ? (
          <Callout tone="error" onDismiss={() => setError("")}>
            {error}
          </Callout>
        ) : null}
        {notice && !error ? (
          <Callout onDismiss={() => setNotice("")}>
            {notice}
          </Callout>
        ) : null}
      </Toasts>
    </main>
  );
}
