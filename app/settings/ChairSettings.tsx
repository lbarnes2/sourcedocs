"use client";

import { useEffect, useRef, useState } from "react";
import { type ReportDirty, useReportDirty } from "./useReportDirty";
import { Armchair, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Section } from "@/app/components/ui";
import { NumericInput } from "@/app/floorplans/NumericInput";
import { DEFAULT_CHAIRS, MAX_CHAIR_TYPES, chairTypes, type ChairType } from "@/lib/floorplans/seating";

function same(a: ChairType[], b: ChairType[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Centimetres in the form, metres in storage. */
const cm = (m: number) => Math.round(m * 1000) / 10;

/** As it's saved: names without stray spaces. */
const tidy = (list: ChairType[]): ChairType[] => list.map((c) => ({ ...c, label: c.label.trim() }));

/**
 * Settings › Chair types: the chairs the Floorplans seating tools offer. The first is the default for
 * new seating blocks, single chairs, Auto layout and Fill an area.
 */
export function ChairSettings({
  saved,
  onSave,
  onDirtyChange
}: {
  /** The stored list (null: never changed), or undefined while settings load. */
  saved: ChairType[] | null | undefined;
  onSave: (chairs: ChairType[] | null) => Promise<void>;
  onDirtyChange: ReportDirty;
}) {
  const loaded = saved !== undefined;
  const current = chairTypes(saved ?? null);
  const [items, setItems] = useState<ChairType[]>(current);
  const [busy, setBusy] = useState(false);

  // Pick up the stored list once it loads and after each save, but never over changes that aren't in it.
  const savedKey = JSON.stringify(saved);
  const shownRef = useRef(current);
  useEffect(() => {
    if (saved === undefined) return;
    const stored = chairTypes(saved);
    const before = shownRef.current;
    shownRef.current = stored;
    setItems((list) => (same(list, before) || same(tidy(list), stored) ? stored : list));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- compared by value: saving another section brings an equal list
  }, [savedKey]);

  const dirty = loaded && !same(items, current);
  useReportDirty("chair", dirty, onDirtyChange);
  const invalid = items.length === 0 || items.some((c) => !c.label.trim());
  const isDefault = same(items, DEFAULT_CHAIRS);

  const patch = (index: number, change: Partial<ChairType>) =>
    setItems((list) => list.map((c, i) => (i === index ? { ...c, ...change } : c)));

  const makeDefault = (index: number) => setItems((list) => [list[index], ...list.filter((_, i) => i !== index)]);

  const add = () =>
    setItems((list) => [...list, { id: `chair-${crypto.randomUUID().slice(0, 8)}`, label: "", widthM: 0.45, depthM: 0.45 }]);

  async function save() {
    setBusy(true);
    try {
      // Saved exactly as the defaults: store nothing, so later changes to the defaults come through.
      await onSave(isDefault ? null : tidy(items));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      id="chairs"
      title={
        <>
          <Armchair size={16} aria-hidden /> Chair types <span className="badge">{items.length}</span>
        </>
      }
      description="The chairs the Floorplans seating tools offer. The default is what new seating blocks, single chairs, Auto layout and Fill an area start with; each block can still pick another or be resized."
      actions={
        <button type="button" className="btn-sm" onClick={add} disabled={!loaded || items.length >= MAX_CHAIR_TYPES}>
          <Plus size={14} aria-hidden /> Add
        </button>
      }
    >
      <div className="stack">
        <div className="table-wrap furniture-table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Width (cm)</th>
                <th>Depth (cm)</th>
                <th>Default</th>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {items.map((c, index) => {
                const label = c.label.trim() || `chair ${index + 1}`;
                return (
                  <tr key={c.id}>
                    <td>
                      <input
                        className="furniture-name"
                        value={c.label}
                        maxLength={40}
                        placeholder="e.g. Stacking chair"
                        aria-label={`Name of ${label}`}
                        aria-invalid={!c.label.trim() || undefined}
                        onChange={(e) => patch(index, { label: e.target.value })}
                      />
                    </td>
                    <td>
                      <NumericInput
                        className="furniture-seats"
                        value={cm(c.widthM)}
                        min={10}
                        max={200}
                        decimals={1}
                        aria-label={`Width of ${label} in centimetres`}
                        onCommit={(v) => v != null && patch(index, { widthM: v / 100 })}
                      />
                    </td>
                    <td>
                      <NumericInput
                        className="furniture-seats"
                        value={cm(c.depthM)}
                        min={10}
                        max={200}
                        decimals={1}
                        aria-label={`Depth of ${label} in centimetres`}
                        onCommit={(v) => v != null && patch(index, { depthM: v / 100 })}
                      />
                    </td>
                    <td>
                      <input
                        type="radio"
                        name="default-chair"
                        checked={index === 0}
                        aria-label={`Make ${label} the default`}
                        title="New seating starts with this chair"
                        onChange={() => makeDefault(index)}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm btn-danger"
                        aria-label={`Remove ${label}`}
                        title={items.length === 1 ? "Keep at least one chair type" : "Remove"}
                        disabled={items.length === 1}
                        onClick={() => setItems((list) => list.filter((_, i) => i !== index))}
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="field-hint" style={{ margin: 0 }}>
          Seating already on a plan keeps its chair size. Rows are spaced from the chair depth plus the seatway you set
          when laying them out.
        </p>
        <div className="row">
          <button type="button" className="btn-primary btn-sm" onClick={() => void save()} disabled={busy || !dirty || invalid}>
            {busy ? "Saving…" : "Save chair types"}
          </button>
          <button type="button" className="btn-sm" onClick={() => setItems(DEFAULT_CHAIRS)} disabled={busy || !loaded || isDefault}>
            <RotateCcw size={14} aria-hidden /> Reset to defaults
          </button>
          <span className="text-muted text-sm">{invalid ? "Every chair type needs a name" : dirty ? "Unsaved changes" : loaded ? "Saved" : ""}</span>
        </div>
      </div>
    </Section>
  );
}
