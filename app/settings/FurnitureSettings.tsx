"use client";

import { useEffect, useRef, useState } from "react";
import { type ReportDirty, useReportDirty } from "./useReportDirty";
import { Plus, RotateCcw, Sofa, Trash2 } from "lucide-react";
import { Section } from "@/app/components/ui";
import { NumericInput } from "@/app/floorplans/NumericInput";
import {
  DEFAULT_FURNITURE,
  MAX_FURNITURE_ITEMS,
  MAX_FURNITURE_SEATS,
  MAX_FURNITURE_SIZE_M,
  furnitureLibrary,
  type FurnitureItem
} from "@/lib/floorplans/furniture";

type TypeValue = `${FurnitureItem["kind"]}:${FurnitureItem["shape"]}`;

const TYPE_OPTIONS: Array<{ value: TypeValue; label: string }> = [
  { value: "item:rect", label: "Furniture, rectangle" },
  { value: "item:round", label: "Furniture, round" },
  { value: "table:rect", label: "Table, rectangle" },
  { value: "table:round", label: "Table, round" }
];

const DEFAULT_ITEM_FILL = "#d9dde2";

function same(a: FurnitureItem[], b: FurnitureItem[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** As it's saved: names without stray spaces. */
const tidy = (list: FurnitureItem[]): FurnitureItem[] => list.map((f) => ({ ...f, name: f.name.trim() }));

/**
 * Settings › Floorplan furniture: what the Floorplans Tables and Furniture menus offer, and at what size.
 * Saved as a whole list; until it's first saved, the built-in defaults are used.
 */
export function FurnitureSettings({
  saved,
  onSave,
  onDirtyChange
}: {
  /** The stored list (null: never changed), or undefined while settings load. */
  saved: FurnitureItem[] | null | undefined;
  onSave: (furniture: FurnitureItem[] | null) => Promise<void>;
  onDirtyChange: ReportDirty;
}) {
  const loaded = saved !== undefined;
  const current = furnitureLibrary(saved ?? null);
  const [items, setItems] = useState<FurnitureItem[]>(current);
  const [busy, setBusy] = useState(false);

  // Pick up the stored list once it loads and after each save, but never over changes that aren't in it.
  const savedKey = JSON.stringify(saved);
  const shownRef = useRef(current);
  useEffect(() => {
    if (saved === undefined) return;
    const stored = furnitureLibrary(saved);
    const before = shownRef.current;
    shownRef.current = stored;
    setItems((list) => (same(list, before) || same(tidy(list), stored) ? stored : list));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- compared by value: saving another section brings an equal list
  }, [savedKey]);

  const dirty = loaded && !same(items, current);
  useReportDirty("furniture", dirty, onDirtyChange);
  const invalid = items.some((f) => !f.name.trim());
  const isDefault = same(items, DEFAULT_FURNITURE);

  const patch = (index: number, change: Partial<FurnitureItem>) =>
    setItems((list) => list.map((f, i) => (i === index ? { ...f, ...change } : f)));

  const setType = (index: number, value: TypeValue) => {
    const [kind, shape] = value.split(":") as [FurnitureItem["kind"], FurnitureItem["shape"]];
    setItems((list) =>
      list.map((f, i) => {
        if (i !== index) return f;
        const next: FurnitureItem = { ...f, kind, shape };
        if (kind === "table") {
          delete next.fill;
          delete next.floor;
          delete next.showName;
          if (shape === "round") delete next.seatsOneSide;
          if (!next.seats) next.seats = shape === "round" ? 8 : 6;
        } else {
          delete next.seatsOneSide;
          next.seats = 0;
          next.fill = f.fill ?? DEFAULT_ITEM_FILL;
          next.showName = f.showName ?? true;
        }
        if (shape === "round") next.depthM = next.widthM;
        return next;
      })
    );
  };

  const add = () =>
    setItems((list) => [
      ...list,
      {
        id: `custom-${crypto.randomUUID()}`,
        name: "",
        kind: "table",
        shape: "rect",
        widthM: 1.83,
        depthM: 0.6,
        seats: 6
      }
    ]);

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
      id="furniture"
      title={
        <>
          <Sofa size={16} aria-hidden /> Floorplan furniture <span className="badge">{items.length}</span>
        </>
      }
      description="What the Floorplans Tables and Furniture menus offer, at real-world size. Standard rounds, cabaret tables, the top table, seating, entrances and keep-clear zones are built in."
      actions={
        <button type="button" className="btn-sm" onClick={add} disabled={!loaded || items.length >= MAX_FURNITURE_ITEMS}>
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
                <th>Type</th>
                <th>Size (m)</th>
                <th>Seats</th>
                <th>Colour</th>
                <th>Options</th>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {items.map((f, index) => {
                const label = f.name.trim() || `item ${index + 1}`;
                const isTable = f.kind === "table";
                return (
                  <tr key={f.id}>
                    <td>
                      <input
                        className="furniture-name"
                        value={f.name}
                        maxLength={60}
                        placeholder="e.g. Trestle table"
                        aria-label={`Name of ${label}`}
                        aria-invalid={!f.name.trim() || undefined}
                        onChange={(e) => patch(index, { name: e.target.value })}
                      />
                    </td>
                    <td>
                      <select
                        value={`${f.kind}:${f.shape}`}
                        aria-label={`Type of ${label}`}
                        onChange={(e) => setType(index, e.target.value as TypeValue)}
                      >
                        {TYPE_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <span className="furniture-size">
                        {f.shape === "round" ? <span className="text-muted">Ø</span> : null}
                        <NumericInput
                          value={f.widthM}
                          min={0.05}
                          max={MAX_FURNITURE_SIZE_M}
                          aria-label={f.shape === "round" ? `Diameter of ${label} in metres` : `Width of ${label} in metres`}
                          onCommit={(v) => v != null && patch(index, f.shape === "round" ? { widthM: v, depthM: v } : { widthM: v })}
                        />
                        {f.shape === "rect" ? (
                          <>
                            <span className="text-muted">×</span>
                            <NumericInput
                              value={f.depthM}
                              min={0.05}
                              max={MAX_FURNITURE_SIZE_M}
                              aria-label={`Depth of ${label} in metres`}
                              onCommit={(v) => v != null && patch(index, { depthM: v })}
                            />
                          </>
                        ) : null}
                      </span>
                    </td>
                    <td>
                      {isTable ? (
                        <NumericInput
                          value={f.seats}
                          min={0}
                          max={MAX_FURNITURE_SEATS}
                          integer
                          className="furniture-seats"
                          aria-label={`Seats at ${label}`}
                          onCommit={(v) => v != null && patch(index, { seats: v })}
                        />
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td>
                      {isTable ? (
                        <span className="text-muted">—</span>
                      ) : (
                        <input
                          type="color"
                          className="furniture-swatch"
                          value={f.fill && f.fill !== "none" ? f.fill : DEFAULT_ITEM_FILL}
                          aria-label={`Colour of ${label}`}
                          onChange={(e) => patch(index, { fill: e.target.value })}
                        />
                      )}
                    </td>
                    <td>
                      <span className="furniture-options">
                        {isTable ? (
                          f.shape === "rect" ? (
                            <label title="Chairs along the front edge only, like a top table">
                              <input type="checkbox" checked={Boolean(f.seatsOneSide)} onChange={(e) => patch(index, { seatsOneSide: e.target.checked || undefined })} />
                              One side
                            </label>
                          ) : null
                        ) : (
                          <>
                            <label title="Print the name on it (it shrinks to fit)">
                              <input type="checkbox" checked={Boolean(f.showName)} onChange={(e) => patch(index, { showName: e.target.checked })} />
                              Name on plan
                            </label>
                            <label title="Lies on the floor, like a stage or dance floor: drawn under tables and chairs">
                              <input type="checkbox" checked={Boolean(f.floor)} onChange={(e) => patch(index, { floor: e.target.checked || undefined })} />
                              Under tables
                            </label>
                          </>
                        )}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm btn-danger"
                        aria-label={`Remove ${label}`}
                        title="Remove"
                        onClick={() => setItems((list) => list.filter((_, i) => i !== index))}
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
              {items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="text-muted">
                    Nothing in the list: the Furniture menu will only offer the built-in items.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <p className="field-hint" style={{ margin: 0 }}>
          Tables are numbered and get chairs; furniture is a named shape. Plans already drawn keep the sizes they were
          drawn at.
        </p>
        <div className="row">
          <button type="button" className="btn-primary btn-sm" onClick={() => void save()} disabled={busy || !dirty || invalid}>
            {busy ? "Saving…" : "Save furniture"}
          </button>
          <button type="button" className="btn-sm" onClick={() => setItems(DEFAULT_FURNITURE)} disabled={busy || !loaded || isDefault}>
            <RotateCcw size={14} aria-hidden /> Reset to defaults
          </button>
          <span className="text-muted text-sm">{invalid ? "Every item needs a name" : dirty ? "Unsaved changes" : loaded ? "Saved" : ""}</span>
        </div>
      </div>
    </Section>
  );
}
