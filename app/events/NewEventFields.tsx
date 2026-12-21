"use client";

import { Field } from "@/app/components/ui";
import { eventWithNumber } from "@/lib/events/sort";
import { MAX_EVENT_NUMBER_CHARS, MAX_EVENT_RECORD_NAME_CHARS } from "@/lib/validation/limits";
import type { EventRecord } from "@/types";

export interface NewEventDraft {
  name: string;
  number: string;
  date: string;
}

/** The few details asked for when adding an event; the rest are on its page. */
export function NewEventFields({
  value,
  onChange,
  events,
  onSubmit
}: {
  value: NewEventDraft;
  onChange: (value: NewEventDraft) => void;
  events: EventRecord[];
  onSubmit: () => void;
}) {
  const clash = eventWithNumber(events, value.number);
  const submitOnEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") onSubmit();
  };
  return (
    <div className="form-grid">
      <Field label="Event name" className="span-all">
        <input
          autoFocus
          value={value.name}
          maxLength={MAX_EVENT_RECORD_NAME_CHARS}
          placeholder="e.g. Smith Wedding"
          onChange={(e) => onChange({ ...value, name: e.target.value })}
          onKeyDown={submitOnEnter}
        />
      </Field>
      <Field
        label={<>Event number <span className="optional">(optional)</span></>}
        hint={clash ? `Already used by ${clash.name}.` : undefined}
      >
        <input
          value={value.number}
          maxLength={MAX_EVENT_NUMBER_CHARS}
          onChange={(e) => onChange({ ...value, number: e.target.value })}
          onKeyDown={submitOnEnter}
        />
      </Field>
      <Field label={<>Date <span className="optional">(optional)</span></>}>
        <input type="date" value={value.date} onChange={(e) => onChange({ ...value, date: e.target.value })} />
      </Field>
    </div>
  );
}
