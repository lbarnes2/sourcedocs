import type { EventRecord } from "@/types";

const byName = (a: EventRecord, b: EventRecord) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

function lastDay(event: EventRecord): string | undefined {
  return event.date && event.endDate && event.endDate > event.date ? event.endDate : event.date;
}

/** What's coming up (soonest first, then those with no date yet) and what's been (latest first). */
export function sortEvents(events: EventRecord[], today: string): { upcoming: EventRecord[]; past: EventRecord[] } {
  const isPast = (e: EventRecord) => Boolean(lastDay(e) && lastDay(e)! < today);
  return {
    upcoming: events.filter((e) => !isPast(e)).sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || byName(a, b)),
    past: events.filter(isPast).sort((a, b) => b.date!.localeCompare(a.date!) || byName(a, b))
  };
}

export function eventMatches(event: EventRecord, query: string, venueName = ""): boolean {
  const q = query.trim().toLowerCase();
  return !q || [event.name, event.number ?? "", event.clientName ?? "", venueName].some((s) => s.toLowerCase().includes(q));
}

/** Another event already using this number, if any. Allowed, but worth pointing out. */
export function eventWithNumber(events: EventRecord[], number: string | undefined, exceptId?: string): EventRecord | undefined {
  const wanted = number?.trim().toLowerCase();
  return wanted ? events.find((e) => e.id !== exceptId && e.number?.trim().toLowerCase() === wanted) : undefined;
}
