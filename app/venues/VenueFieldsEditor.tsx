"use client";

import { Plus, X } from "lucide-react";
import { useId } from "react";
import type { VenueField } from "@/types";

/**
 * Free-form details as label + value rows ("Fire alarm test" → "Tuesdays, 11am"). Nothing is required;
 * suggested labels come from the lists in Settings, then labels used on other venues.
 */
export function VenueFieldsEditor({
  fields,
  onChange,
  suggestions,
  addLabel = "Add a detail"
}: {
  fields: VenueField[];
  onChange: (fields: VenueField[]) => void;
  suggestions: string[];
  addLabel?: string;
}) {
  const listId = useId();
  const add = (label = "") => onChange([...fields, { id: crypto.randomUUID(), label, value: "" }]);
  const patch = (id: string, p: Partial<VenueField>) => onChange(fields.map((f) => (f.id === id ? { ...f, ...p } : f)));

  return (
    <div className="stack stack--sm">
      {fields.length ? (
        <div className="venue-fields">
          {fields.map((f) => (
            <div className="venue-field-row" key={f.id}>
              <input
                className="venue-field-label"
                value={f.label}
                list={listId}
                maxLength={100}
                placeholder="Label"
                aria-label="Detail label"
                onChange={(e) => patch(f.id, { label: e.target.value })}
              />
              <textarea
                className="venue-field-value"
                rows={1}
                value={f.value}
                maxLength={2000}
                placeholder="Value"
                aria-label={f.label ? `${f.label}` : "Detail value"}
                autoFocus={!f.value && Boolean(f.label)}
                onChange={(e) => patch(f.id, { value: e.target.value })}
              />
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                title="Remove"
                aria-label={`Remove ${f.label || "detail"}`}
                onClick={() => onChange(fields.filter((x) => x.id !== f.id))}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      <div className="row venue-field-add">
        <button type="button" className="btn-sm" onClick={() => add()}>
          <Plus size={14} aria-hidden /> {addLabel}
        </button>
        {suggestions.slice(0, 6).map((s) => (
          <button key={s} type="button" className="chip chip--sm chip--suggest" onClick={() => add(s)}>
            <Plus size={12} aria-hidden /> {s}
          </button>
        ))}
      </div>
    </div>
  );
}
