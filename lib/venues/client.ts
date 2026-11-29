/**
 * Browser-side helpers for the shared venues, for any tool that wants to list or pick a venue or room.
 * Tools that keep their own data about a venue use their own API route for it (see `types/venues.ts`).
 */
import { readResponseError } from "@/lib/http/readError";
import type { Venue, VenueDetailsUpdate } from "@/types";

export async function fetchVenues(): Promise<Venue[]> {
  const res = await fetch("/api/venues");
  if (!res.ok) throw new Error(await readResponseError(res, "Could not load venues."));
  return ((await res.json()) as { venues: Venue[] }).venues;
}

export async function fetchVenue(id: string): Promise<Venue> {
  const res = await fetch(`/api/venues/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(await readResponseError(res, "Could not load the venue."));
  return ((await res.json()) as { venue: Venue }).venue;
}

export async function createVenue(name: string, logoKey?: string | null): Promise<Venue> {
  const res = await fetch("/api/venues", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, logoKey: logoKey ?? null })
  });
  if (!res.ok) throw new Error(await readResponseError(res, "Could not add the venue."));
  return ((await res.json()) as { venue: Venue }).venue;
}

export async function saveVenueDetails(id: string, update: VenueDetailsUpdate): Promise<Venue> {
  const res = await fetch(`/api/venues/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update)
  });
  if (!res.ok) throw new Error(await readResponseError(res, "Could not save the venue."));
  return ((await res.json()) as { venue: Venue }).venue;
}

export async function deleteVenue(id: string): Promise<void> {
  const res = await fetch(`/api/venues/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await readResponseError(res, "Could not delete the venue."));
}

/** Labels offered when adding a custom field, before any have been used. */
export const VENUE_FIELD_SUGGESTIONS = [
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

export const ROOM_FIELD_SUGGESTIONS = [
  "Capacity (dinner)",
  "Capacity (theatre)",
  "Capacity (reception)",
  "Ceiling height",
  "Floor",
  "Power",
  "Nearest fire exit",
  "Access"
];

/**
 * Labels to suggest: ones already used elsewhere (most used first), then the built-in ones, without
 * any the list already has.
 */
export function fieldLabelSuggestions(used: string[], builtIn: string[], present: string[]): string[] {
  const key = (s: string) => s.trim().toLowerCase();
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
  const offer = (label: string) => {
    const k = key(label);
    if (have.has(k) || out.some((o) => key(o) === k)) return;
    out.push(label);
  };
  [...counts.values()].sort((a, b) => b.n - a.n).forEach(({ label }) => offer(label));
  builtIn.forEach(offer);
  return out;
}
