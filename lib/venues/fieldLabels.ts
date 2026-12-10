/**
 * The detail labels the Venues page suggests ("Fire alarm test", "Capacity (dinner)"…). They're only
 * suggestions: nothing refers to them, each venue and room keeps its own copy of a label, so changing
 * the lists in Settings never changes a venue.
 */

/** Built in: offered until the list is changed in Settings. */
export const BUILTIN_VENUE_FIELD_LABELS = [
  "Venue contact",
  "Duty manager phone",
  "Fire alarm test",
  "Nearest defibrillator",
  "First aid kit",
  "Assembly point",
  "Parking",
  "Loading access",
  "Wi-Fi"
];

export const BUILTIN_ROOM_FIELD_LABELS = [
  "Capacity (dinner)",
  "Capacity (theatre)",
  "Capacity (reception)",
  "Ceiling height",
  "Floor",
  "Power",
  "Nearest fire exit",
  "Access"
];

/** Most labels either list can hold. */
export const MAX_FIELD_LABELS = 50;
/** As long as a detail's label can be. */
export const MAX_FIELD_LABEL_CHARS = 100;

const key = (s: string) => s.trim().toLowerCase();

/** Trimmed, without blanks or repeats (ignoring case; the first spelling wins). */
export function cleanFieldLabels(labels: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of labels) {
    const label = raw.trim();
    if (!label || seen.has(key(label))) continue;
    seen.add(key(label));
    out.push(label);
  }
  return out;
}

/** The lists in use: the saved ones, or the built-in ones for a list never changed (null). */
export function venueFieldLabels(settings: { venueFieldLabels?: string[] | null } | null | undefined): string[] {
  return settings?.venueFieldLabels ?? BUILTIN_VENUE_FIELD_LABELS;
}

export function roomFieldLabels(settings: { roomFieldLabels?: string[] | null } | null | undefined): string[] {
  return settings?.roomFieldLabels ?? BUILTIN_ROOM_FIELD_LABELS;
}

/**
 * Labels to suggest: the Settings list first, in its order, then ones already used elsewhere (most used
 * first), without any the venue or room already has.
 */
export function fieldLabelSuggestions(used: string[], configured: string[], present: string[]): string[] {
  const have = new Set(present.map(key));
  const counts = new Map<string, { label: string; n: number }>();
  for (const label of used) {
    const k = key(label);
    if (!k) continue;
    const c = counts.get(k);
    if (c) c.n += 1;
    else counts.set(k, { label: label.trim(), n: 1 });
  }
  const out: string[] = [];
  const taken = new Set<string>();
  const offer = (label: string) => {
    const k = key(label);
    if (!k || have.has(k) || taken.has(k)) return;
    taken.add(k);
    out.push(label.trim());
  };
  configured.forEach(offer);
  [...counts.values()].sort((a, b) => b.n - a.n).forEach(({ label }) => offer(label));
  return out;
}
