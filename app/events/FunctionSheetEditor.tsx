"use client";

import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { Field } from "@/app/components/ui";
import { MAX_FUNCTION_SHEET_NOTE_CHARS, MAX_RUNNING_ORDER_ITEMS, MAX_TEAM_MEMBERS } from "@/lib/validation/limits";
import { FUNCTION_SHEET_NOTES, type FunctionSheetNoteKey, type RunningOrderItem, type TeamMember } from "@/types/events";
import type { VenueRoom } from "@/types";

export type FunctionSheetDraft = { runningOrder: RunningOrderItem[]; team: TeamMember[] } & Record<FunctionSheetNoteKey, string>;

const newId = () => crypto.randomUUID();
const dayLabel = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** Every day from `date` to `endDate`, when the event runs over more than one (at most a month). */
export function eventDays(date: string, endDate: string): string[] {
  if (!date || !endDate || endDate <= date) return [];
  const days: string[] = [];
  for (let d = new Date(`${date}T12:00:00Z`); days.length < 31; d.setUTCDate(d.getUTCDate() + 1)) {
    const iso = d.toISOString().slice(0, 10);
    if (iso > endDate) break;
    days.push(iso);
  }
  return days;
}

/** Times before this belong to the end of the evening (carriages at 00:30), not the start of the day. */
const DAY_STARTS = "04:00";
/** Day (lines for any day first, as they print), then start time; lines with no time go last in their day. */
const orderKey = (i: RunningOrderItem) => {
  const time = i.time ?? i.endTime;
  return `${i.day ?? "0000"}|${!time ? "3" : `${time < DAY_STARTS ? "2" : "1"}${time}`}`;
};
export const isInTimeOrder = (items: RunningOrderItem[]) => items.every((item, n) => n === 0 || orderKey(items[n - 1]) <= orderKey(item));
const sortByTime = (items: RunningOrderItem[]) => [...items].sort((a, b) => orderKey(a).localeCompare(orderKey(b)));

function move<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function FunctionSheetEditor({
  value,
  onChange,
  rooms,
  days
}: {
  value: FunctionSheetDraft;
  onChange: (patch: Partial<FunctionSheetDraft>) => void;
  /** The event's rooms, to say where each line happens. */
  rooms: VenueRoom[];
  /** The event's days, when it runs over several. */
  days: string[];
}) {
  const { runningOrder, team } = value;
  const setLine = (index: number, patch: Partial<RunningOrderItem>) =>
    onChange({ runningOrder: runningOrder.map((item, n) => (n === index ? { ...item, ...patch } : item)) });
  const setMember = (index: number, patch: Partial<TeamMember>) => onChange({ team: team.map((m, n) => (n === index ? { ...m, ...patch } : m)) });
  const roomMissing = (id?: string) => Boolean(id) && !rooms.some((r) => r.id === id || r.formerIds?.includes(id!));

  function addLine() {
    const last = runningOrder[runningOrder.length - 1];
    onChange({ runningOrder: [...runningOrder, { id: newId(), what: "", ...(last?.day ? { day: last.day } : {}) }] });
  }

  return (
    <div className="stack">
      <div className="stack stack--sm">
        <div className="row row--between">
          <strong className="field-label">Running order</strong>
          {runningOrder.length > 1 && !isInTimeOrder(runningOrder) ? (
            <button type="button" className="btn-sm btn-ghost" onClick={() => onChange({ runningOrder: sortByTime(runningOrder) })}>
              Sort by time
            </button>
          ) : null}
        </div>
        {runningOrder.length ? (
          <ol className={`ro-list${days.length ? " ro-list--days" : ""}${rooms.length ? " ro-list--rooms" : ""}`}>
            {runningOrder.map((item, n) => (
              <li key={item.id} className="ro-row">
                {days.length ? (
                  <select aria-label="Day" value={item.day ?? ""} onChange={(e) => setLine(n, { day: e.target.value || undefined })}>
                    <option value="">Any day</option>
                    {days.map((d) => (
                      <option key={d} value={d}>
                        {dayLabel(d)}
                      </option>
                    ))}
                    {item.day && !days.includes(item.day) ? <option value={item.day}>{dayLabel(item.day)} (not an event day)</option> : null}
                  </select>
                ) : null}
                <span className="ro-times">
                  <input type="time" aria-label="Start time" value={item.time ?? ""} onChange={(e) => setLine(n, { time: e.target.value || undefined })} />
                  <span className="text-muted" aria-hidden>
                    –
                  </span>
                  <input type="time" aria-label="End time" value={item.endTime ?? ""} onChange={(e) => setLine(n, { endTime: e.target.value || undefined })} />
                </span>
                <input aria-label="What happens" placeholder="e.g. Guests arrive, drinks reception" maxLength={500} value={item.what} onChange={(e) => setLine(n, { what: e.target.value })} />
                {rooms.length ? (
                  <select aria-label="Where" value={item.roomId ?? ""} onChange={(e) => setLine(n, { roomId: e.target.value || undefined })}>
                    <option value="">Where?</option>
                    {rooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                    {roomMissing(item.roomId) ? <option value={item.roomId}>A room no longer in this event</option> : null}
                  </select>
                ) : null}
                <input aria-label="Notes" placeholder="Notes" maxLength={2000} value={item.notes ?? ""} onChange={(e) => setLine(n, { notes: e.target.value || undefined })} />
                <span className="ro-actions">
                  <button type="button" className="icon-btn icon-btn--sm" aria-label="Move up" disabled={n === 0} onClick={() => onChange({ runningOrder: move(runningOrder, n, n - 1) })}>
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm"
                    aria-label="Move down"
                    disabled={n === runningOrder.length - 1}
                    onClick={() => onChange({ runningOrder: move(runningOrder, n, n + 1) })}
                  >
                    <ArrowDown size={14} />
                  </button>
                  <button type="button" className="icon-btn icon-btn--sm" aria-label="Remove this line" onClick={() => onChange({ runningOrder: runningOrder.filter((_, i) => i !== n) })}>
                    <X size={14} />
                  </button>
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="field-hint" style={{ margin: 0 }}>
            Nothing yet. Add what happens and when: arrivals, speeches, each course, carriages.
          </p>
        )}
        <div>
          <button type="button" className="btn-sm" disabled={runningOrder.length >= MAX_RUNNING_ORDER_ITEMS} onClick={addLine}>
            <Plus size={14} aria-hidden /> Add a line
          </button>
        </div>
      </div>

      <div className="stack stack--sm">
        <strong className="field-label">Team on the day</strong>
        <p className="field-hint" style={{ margin: 0 }}>
          Roles and names only. Phone numbers wait until the app has user accounts.
        </p>
        {team.length ? (
          <ul className="team-list">
            {team.map((m, n) => (
              <li key={m.id} className="team-row">
                <input aria-label="Role" placeholder="e.g. Duty manager" maxLength={120} value={m.role} onChange={(e) => setMember(n, { role: e.target.value })} />
                <input aria-label="Name" placeholder="Name" maxLength={200} value={m.name} onChange={(e) => setMember(n, { name: e.target.value })} />
                <button type="button" className="icon-btn icon-btn--sm" aria-label="Remove this person" onClick={() => onChange({ team: team.filter((_, i) => i !== n) })}>
                  <X size={14} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div>
          <button
            type="button"
            className="btn-sm"
            disabled={team.length >= MAX_TEAM_MEMBERS}
            onClick={() => onChange({ team: [...team, { id: newId(), role: team.length ? "" : "Event lead", name: "" }] })}
          >
            <Plus size={14} aria-hidden /> Add a person
          </button>
        </div>
      </div>

      <div className="form-grid">
        {FUNCTION_SHEET_NOTES.map(({ key, title, hint }) => (
          <Field key={key} label={title} hint={hint}>
            <textarea rows={4} maxLength={MAX_FUNCTION_SHEET_NOTE_CHARS} value={value[key]} onChange={(e) => onChange({ [key]: e.target.value })} />
          </Field>
        ))}
      </div>
    </div>
  );
}
