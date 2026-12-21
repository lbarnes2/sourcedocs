"use client";

import { useEffect, useRef, useState } from "react";
import { type ReportDirty, useReportDirty } from "./useReportDirty";
import { ArrowDown, ArrowUp, ListPlus, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Section } from "@/app/components/ui";
import {
  BUILTIN_ROOM_FIELD_LABELS,
  BUILTIN_VENUE_FIELD_LABELS,
  MAX_FIELD_LABEL_CHARS,
  MAX_FIELD_LABELS,
  cleanFieldLabels
} from "@/lib/venues/fieldLabels";

type Lists = { venue: string[]; room: string[] };
type Saved = { venueFieldLabels: string[] | null; roomFieldLabels: string[] | null };

const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);
/** Rows being edited carry an id, so React keeps each input's focus as rows move. */
type Row = { id: string; label: string };
const rowsOf = (labels: string[]): Row[] => labels.map((label) => ({ id: crypto.randomUUID(), label }));
const labelsOf = (rows: Row[]) => rows.map((r) => r.label);

/** The first label listed twice (ignoring case and spaces), if any. */
function repeated(rows: Row[]): string | null {
  const seen = new Set<string>();
  for (const r of rows) {
    const k = r.label.trim().toLowerCase();
    if (!k) continue;
    if (seen.has(k)) return r.label.trim();
    seen.add(k);
  }
  return null;
}

/**
 * Settings › Suggested details: the labels the Venues page suggests for venue and room details. Only
 * suggestions: changing them never changes a venue. A list saved exactly as the built-in one is stored as
 * "never changed", so it follows the built-in list.
 */
export function VenueDetailSettings({
  saved,
  onSave,
  onDirtyChange
}: {
  /** The stored lists, or undefined while settings load. */
  saved: Saved | undefined;
  onSave: (lists: Saved) => Promise<void>;
  onDirtyChange: ReportDirty;
}) {
  const loaded = saved !== undefined;
  const current: Lists = {
    venue: saved?.venueFieldLabels ?? BUILTIN_VENUE_FIELD_LABELS,
    room: saved?.roomFieldLabels ?? BUILTIN_ROOM_FIELD_LABELS
  };
  const [venueRows, setVenueRows] = useState<Row[]>(() => rowsOf(current.venue));
  const [roomRows, setRoomRows] = useState<Row[]>(() => rowsOf(current.room));
  const [busy, setBusy] = useState(false);

  // Pick up the stored lists once they load and after each save, but never over changes that aren't in them.
  const shownRef = useRef(current);
  const savedKey = JSON.stringify(saved ?? null);
  useEffect(() => {
    if (!saved) return;
    const before = shownRef.current;
    shownRef.current = current;
    const follow = (was: string[], stored: string[]) => (rows: Row[]) => {
      const labels = cleanFieldLabels(labelsOf(rows));
      return same(labels, was) || same(labels, stored) ? rowsOf(stored) : rows;
    };
    setVenueRows(follow(before.venue, current.venue));
    setRoomRows(follow(before.room, current.room));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- compared by value: a new object with the same lists changes nothing
  }, [savedKey]);

  const venue = cleanFieldLabels(labelsOf(venueRows));
  const room = cleanFieldLabels(labelsOf(roomRows));
  const repeat = repeated(venueRows) ?? repeated(roomRows);
  const dirty = loaded && (!same(venue, current.venue) || !same(room, current.room));
  useReportDirty("venue-details", dirty, onDirtyChange);

  async function save() {
    setBusy(true);
    try {
      // A list saved as the built-in one is stored as "never changed", so it keeps following the built-ins.
      await onSave({
        venueFieldLabels: same(venue, BUILTIN_VENUE_FIELD_LABELS) ? null : venue,
        roomFieldLabels: same(room, BUILTIN_ROOM_FIELD_LABELS) ? null : room
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      id="venue-details"
      title={
        <>
          <ListPlus size={16} aria-hidden /> Suggested details
        </>
      }
      description="The details the Venues page suggests when adding one to a venue or a room, in this order. They're only suggestions: anything can still be typed, and changing or removing one here doesn't change any venue. Labels already used on other venues are suggested after these."
    >
      <div className="stack">
        <div className="label-lists">
          <LabelList title="Venues" rows={venueRows} onChange={setVenueRows} builtIn={BUILTIN_VENUE_FIELD_LABELS} disabled={!loaded || busy} placeholder="e.g. Fire alarm test" />
          <LabelList title="Rooms" rows={roomRows} onChange={setRoomRows} builtIn={BUILTIN_ROOM_FIELD_LABELS} disabled={!loaded || busy} placeholder="e.g. Capacity (dinner)" />
        </div>
        <p className="field-hint" style={{ margin: 0 }}>
          The first six of each list show as buttons under a venue&apos;s or room&apos;s details; the rest are offered as you type a label.
        </p>
        <div className="row">
          <button type="button" className="btn-primary btn-sm" onClick={() => void save()} disabled={busy || !dirty || Boolean(repeat)}>
            {busy ? "Saving…" : "Save suggested details"}
          </button>
          <span className="text-muted text-sm">
            {repeat ? `“${repeat}” is listed twice` : dirty ? "Unsaved changes" : loaded ? "Saved" : ""}
          </span>
        </div>
      </div>
    </Section>
  );
}

function LabelList({
  title,
  rows,
  onChange,
  builtIn,
  disabled,
  placeholder
}: {
  title: string;
  rows: Row[];
  onChange: (rows: Row[]) => void;
  builtIn: string[];
  disabled: boolean;
  placeholder: string;
}) {
  const isBuiltIn = same(cleanFieldLabels(labelsOf(rows)), builtIn);
  const keyOf = (s: string) => s.trim().toLowerCase();
  const move = (i: number, by: -1 | 1) => {
    const next = [...rows];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  return (
    <div className="label-list">
      <div className="label-list-head">
        <strong>{title}</strong>
        <span className="badge">{rows.length}</span>
        <button
          type="button"
          className="btn-sm btn-ghost"
          disabled={disabled || isBuiltIn}
          title="Go back to the built-in list"
          onClick={() => onChange(rowsOf(builtIn))}
        >
          <RotateCcw size={13} aria-hidden /> Built-in list
        </button>
      </div>
      {rows.length ? (
        <ol className="label-list-rows">
          {rows.map((r, i) => {
            const twice = Boolean(r.label.trim()) && rows.findIndex((x) => keyOf(x.label) === keyOf(r.label)) !== i;
            const name = r.label.trim() || `label ${i + 1}`;
            return (
              <li key={r.id}>
                <input
                  value={r.label}
                  maxLength={MAX_FIELD_LABEL_CHARS}
                  placeholder={placeholder}
                  aria-label={`${title}: ${name}`}
                  aria-invalid={twice || undefined}
                  title={twice ? "Already in the list" : undefined}
                  disabled={disabled}
                  autoFocus={!r.label && i === rows.length - 1}
                  onChange={(e) => onChange(rows.map((x) => (x.id === r.id ? { ...x, label: e.target.value } : x)))}
                />
                <button type="button" className="icon-btn icon-btn--sm" aria-label={`Move ${name} up`} title="Move up" disabled={disabled || i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp size={13} />
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn--sm"
                  aria-label={`Move ${name} down`}
                  title="Move down"
                  disabled={disabled || i === rows.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown size={13} />
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn--sm btn-danger"
                  aria-label={`Remove ${name}`}
                  title="Remove"
                  disabled={disabled}
                  onClick={() => onChange(rows.filter((x) => x.id !== r.id))}
                >
                  <Trash2 size={13} />
                </button>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="text-muted text-sm" style={{ margin: 0 }}>
          None: only labels used on other venues are suggested.
        </p>
      )}
      <button
        type="button"
        className="btn-sm"
        disabled={disabled || rows.length >= MAX_FIELD_LABELS}
        title={rows.length >= MAX_FIELD_LABELS ? `${MAX_FIELD_LABELS} is the most a list can hold` : undefined}
        onClick={() => onChange([...rows, { id: crypto.randomUUID(), label: "" }])}
      >
        <Plus size={14} aria-hidden /> Add a label
      </button>
    </div>
  );
}
