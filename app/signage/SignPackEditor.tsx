"use client";

import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { LogoPicker, type LogoPickerItem } from "@/app/components/LogoPicker";
import { ColorField, Field, Segmented } from "@/app/components/ui";
import { defaultSignageTheme } from "@/lib/defaults";
import { PAPER_SIZE_OPTIONS } from "@/lib/paperSizes";
import * as limits from "@/lib/validation/limits";
import type { PaperSize, VenueSignagePack, VenueSignageSlot } from "@/types";
import { ArrowGlyph, ArrowSymbolPicker } from "./ArrowSymbolPicker";

const ORIENTATION_OPTIONS = [
  { value: "portrait" as const, label: "Portrait" },
  { value: "landscape" as const, label: "Landscape" }
];

/** Optional text input that stores `undefined` when cleared. */
function optional(value: string): string | undefined {
  return value ? value : undefined;
}

export function emptySlot(): VenueSignageSlot {
  return { count: 1, paperSize: "A4", orientation: "portrait", arrow: "up" };
}

/**
 * A new pack: one sign, with the venue's name as the venue line. A room's pack takes its colours, venue
 * line and client logo from the venue's pack when there is one; its room line follows the room's name.
 */
export function newSignagePack(venueName: string, venuePack?: VenueSignagePack | null): VenueSignagePack {
  return {
    slots: [emptySlot()],
    theme: { ...(venuePack?.theme ?? defaultSignageTheme) },
    venueLabel: venuePack?.venueLabel ?? (venueName.trim() || undefined),
    clientLogoKey: venuePack?.clientLogoKey
  };
}

/* -------------------------------------------------------------------------- */
/* One sign in the pack                                                        */
/* -------------------------------------------------------------------------- */

function SlotEditor({
  slot,
  index,
  canRemove,
  busy,
  onChange,
  onRemove
}: {
  slot: VenueSignageSlot;
  index: number;
  canRemove: boolean;
  busy: boolean;
  onChange: (patch: Partial<VenueSignageSlot>) => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(() => Boolean(slot.message));
  return (
    <div className={`slot${open ? " slot--open" : ""}`}>
      <div className="slot-row">
        <span className="slot-index">{index + 1}</span>
        <label className="slot-count" title="Number of copies">
          <input
            type="number"
            min={1}
            max={500}
            value={slot.count}
            aria-label={`Copies of sign ${index + 1}`}
            onChange={(e) => onChange({ count: Math.max(1, Math.min(500, Math.round(Number(e.target.value)) || 1)) })}
          />
          <span aria-hidden>×</span>
        </label>
        <select
          className="slot-paper"
          value={slot.paperSize}
          aria-label={`Paper size for sign ${index + 1}`}
          onChange={(e) => onChange({ paperSize: e.target.value as PaperSize })}
        >
          {PAPER_SIZE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <Segmented
          size="sm"
          value={slot.orientation}
          options={ORIENTATION_OPTIONS}
          onChange={(orientation) => onChange({ orientation })}
          aria-label={`Orientation for sign ${index + 1}`}
        />
        <ArrowSymbolPicker
          compact
          value={slot.arrow}
          onChange={(arrow) => onChange({ arrow })}
          disabled={busy}
          aria-label={`Arrow for sign ${index + 1}`}
        />
        <span className="slot-tags">
          {slot.message ? <span className="badge">Message</span> : null}
        </span>
        <span className="slot-actions">
        <button
          type="button"
          className="icon-btn icon-btn--sm"
          aria-expanded={open}
          aria-label={open ? "Hide sign message" : "Add or edit sign message"}
          title={open ? "Hide message" : "Sign message"}
          onClick={() => setOpen((o) => !o)}
        >
          <ChevronDown size={16} className={`card-chevron${open ? " card-chevron--open" : ""}`} />
        </button>
        <button
          type="button"
          className="icon-btn icon-btn--sm btn-danger"
          aria-label={`Remove sign ${index + 1}`}
          title="Remove sign"
          disabled={!canRemove}
          onClick={onRemove}
        >
          <Trash2 size={15} />
        </button>
        </span>
      </div>
      {open ? (
        <div className="slot-body">
          <Field label={<>Sign message <span className="optional">(optional)</span></>} hint="Printed above the arrow on this sign for every event.">
            <textarea
              rows={2}
              value={slot.message ?? ""}
              maxLength={limits.MAX_SIGNAGE_MESSAGE_CHARS}
              placeholder="e.g. Please use the left hand entrance"
              onChange={(e) => onChange({ message: optional(e.target.value) })}
            />
          </Field>
        </div>
      ) : null}
    </div>
  );
}

/** Summary of what a pack prints, e.g. "3 × A4 portrait ↑". */
export function PackSummary({ slots }: { slots: VenueSignageSlot[] }) {
  const total = slots.reduce((sum, slot) => sum + slot.count, 0);
  const paperSizes = Array.from(new Set(slots.map((slot) => slot.paperSize)));
  return (
    <div className="pack-summary">
      <div className="pack-summary-head">
        <span>
          <strong>{total}</strong> sign{total === 1 ? "" : "s"} · {paperSizes.length} PDF{paperSizes.length === 1 ? "" : "s"} (
          {paperSizes.join(", ")})
        </span>
      </div>
      <ul className="pack-summary-list">
        {slots.map((slot, index) => (
          <li key={index}>
            <span className="pack-summary-glyph" aria-hidden>
              <ArrowGlyph value={slot.arrow} size={16} />
            </span>
            <span>
              {slot.count} × {slot.paperSize} {slot.orientation}
            </span>
            {slot.message ? <span className="text-muted pack-summary-msg">“{slot.message}”</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Edit a sign pack (a venue's or a room's): the venue and room lines, the signs in print order, colours
 * and the default client logo. (The venue logo is the venue's own, set with its details.)
 */
export function SignPackEditor({
  pack,
  onChange,
  roomName,
  clientLogos,
  logosConfigured,
  busy
}: {
  pack: VenueSignagePack;
  /** Set for a room's pack: the room line prints this when left blank. */
  roomName?: string;
  onChange: (fn: (pack: VenueSignagePack) => VenueSignagePack) => void;
  clientLogos: LogoPickerItem[];
  logosConfigured: boolean;
  busy: boolean;
}) {
  /** Stable React keys for the sign rows, so an expanded row stays with its sign when another is removed. */
  const keysRef = useRef<string[]>([]);
  const nextKeyRef = useRef(0);
  const newKey = () => `slot-${(nextKeyRef.current += 1)}`;
  while (keysRef.current.length < pack.slots.length) keysRef.current.push(newKey());
  if (keysRef.current.length > pack.slots.length) keysRef.current.length = pack.slots.length;

  function updateSlot(index: number, patch: Partial<VenueSignageSlot>) {
    onChange((p) => ({ ...p, slots: p.slots.map((s, i) => (i === index ? { ...s, ...patch } : s)) }));
  }

  function removeSlot(index: number) {
    if (pack.slots.length <= 1) return;
    keysRef.current = keysRef.current.filter((_, i) => i !== index);
    onChange((p) => ({ ...p, slots: p.slots.filter((_, i) => i !== index) }));
  }

  const setTheme = (key: keyof VenueSignagePack["theme"]) => (v: string) => onChange((p) => ({ ...p, theme: { ...p.theme, [key]: v } }));

  return (
    <div className="stack">
      <div className="form-grid">
        <Field label="Venue line" hint="Bold, below the event name. Can be changed per event.">
          <input
            value={pack.venueLabel ?? ""}
            maxLength={limits.MAX_SIGNAGE_VENUE_LABEL_CHARS}
            onChange={(e) => onChange((p) => ({ ...p, venueLabel: optional(e.target.value) }))}
            placeholder="e.g. The Grand Hotel"
          />
        </Field>
        <Field
          label={roomName != null ? "Room line" : <>Room line <span className="optional">(optional)</span></>}
          hint={roomName != null ? "Under the venue line. Leave blank to print the room's name." : "Regular weight, under the venue line."}
        >
          <input
            value={pack.subVenueLabel ?? ""}
            maxLength={limits.MAX_SIGNAGE_VENUE_LABEL_CHARS}
            onChange={(e) => onChange((p) => ({ ...p, subVenueLabel: optional(e.target.value) }))}
            placeholder={roomName != null ? roomName || "The room's name" : "e.g. Oak Room"}
          />
        </Field>
      </div>

      <div>
        <h3 className="subhead">Signs in this pack</h3>
        <p className="field-hint" style={{ margin: "-4px 0 10px" }}>
          Printed in this order, one event per sign. Expand a sign to add a fixed message.
        </p>
        <div className="stack stack--sm">
          {pack.slots.map((slot, index) => (
            <SlotEditor
              key={keysRef.current[index]}
              slot={slot}
              index={index}
              canRemove={pack.slots.length > 1}
              busy={busy}
              onChange={(patch) => updateSlot(index, patch)}
              onRemove={() => removeSlot(index)}
            />
          ))}
          <button
            type="button"
            className="btn-dashed"
            onClick={() => {
              keysRef.current = [...keysRef.current, newKey()];
              onChange((p) => ({ ...p, slots: [...p.slots, emptySlot()] }));
            }}
          >
            <Plus size={15} aria-hidden /> Add sign
          </button>
        </div>
      </div>

      <div>
        <h3 className="subhead">Branding</h3>
        <div className="stack">
          <div className="color-row">
            <ColorField label="Primary" value={pack.theme.primaryColor} onChange={setTheme("primaryColor")} />
            <ColorField label="Accent" value={pack.theme.accentColor} onChange={setTheme("accentColor")} />
            <ColorField label="Text" value={pack.theme.textColor} onChange={setTheme("textColor")} />
          </div>
          <div className="form-grid">
            <LogoPicker
              title="Default client logo"
              items={clientLogos}
              value={pack.clientLogoKey ?? ""}
              onChange={(key) => onChange((p) => ({ ...p, clientLogoKey: key || undefined }))}
              emptyOption={{ label: "None", value: "" }}
              disabled={!logosConfigured || busy}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
