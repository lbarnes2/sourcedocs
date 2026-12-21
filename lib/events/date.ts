/** Event dates are plain days (YYYY-MM-DD), worked out in UTC so no time zone can move them. */

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Today where the user is, not in UTC. */
export function todayIso(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

function format(iso: string, options: Intl.DateTimeFormatOptions): string {
  // Some browsers put a comma after the weekday; signs shouldn't depend on which one is used.
  return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`)).replace(/,/g, "");
}

/** "Saturday 20 June 2026", or "Friday 19 – Sunday 21 June 2026" over several days. */
export function writtenDate(date?: string, endDate?: string): string {
  if (!date) return "";
  const last = format(endDate && endDate > date ? endDate : date, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  if (!endDate || endDate <= date) return last;
  const sameYear = date.slice(0, 4) === endDate.slice(0, 4);
  const sameMonth = date.slice(0, 7) === endDate.slice(0, 7);
  const first = format(date, {
    weekday: "long",
    day: "numeric",
    ...(sameMonth ? {} : { month: "long" }),
    ...(sameYear ? {} : { year: "numeric" })
  });
  return `${first} – ${last}`;
}

/** The date as it prints on documents: the event's own wording, or the date written out. */
export function eventDateText(event: { date?: string; endDate?: string; dateText?: string }): string {
  return event.dateText?.trim() || writtenDate(event.date, event.endDate);
}

/**
 * The day in a typed date such as "Thursday 9th April 2026", or undefined if there isn't exactly one
 * clear day with a year in it. Only a starting point: the user sees it before it's saved.
 */
export function parseWrittenDate(text: string): string | undefined {
  const found = [...text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})\.?,?\s+(\d{4})\b/gi)];
  if (found.length !== 1 || /[-–—]|\bto\b|&|\band\b/i.test(text)) return undefined;
  const [, day, monthText, year] = found[0];
  const month = MONTHS.findIndex((m) => m === monthText.toLowerCase() || m.slice(0, 3) === monthText.toLowerCase());
  if (month < 0) return undefined;
  const iso = `${year}-${String(month + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
  return isIsoDate(iso) ? iso : undefined;
}
