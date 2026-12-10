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
