import { listBuffetMenusUsingLogoKey, replaceVenueLogoKeyInAllBuffetMenus } from "@/lib/buffetMenu/savedR2";
import { listEvents, updateEvent } from "@/lib/events/store";
import {
  listFloorplanLogoUsage,
  replaceClientLogoKeyInAllFloorplans,
  replaceVenueLogoKeyInAllFloorplans
} from "@/lib/floorplans/store";
import {
  listProjectLogoUsage,
  replaceClientLogoKeyInAllProjects,
  replaceVenueLogoKeyInAllProjects
} from "@/lib/projects/replaceVenueLogoInProjects";
import { listVenues, updateVenue } from "@/lib/venues/store";
import type { VenueSignagePack } from "@/types";

export async function replaceVenueLogoKeyAfterRename(oldKey: string, newKey: string): Promise<void> {
  for (const v of await listVenues()) {
    if (v.logoKey === oldKey) await updateVenue(v.id, (venue) => ({ ...venue, logoKey: newKey }));
  }
  await replaceVenueLogoKeyInAllProjects(oldKey, newKey);
  await replaceVenueLogoKeyInAllFloorplans(oldKey, newKey);
  await replaceVenueLogoKeyInAllBuffetMenus(oldKey, newKey);
}

export async function replaceClientLogoKeyAfterRename(oldKey: string, newKey: string): Promise<void> {
  const swap = <T extends { signage?: VenueSignagePack }>(o: T): T =>
    o.signage?.clientLogoKey === oldKey ? { ...o, signage: { ...o.signage, clientLogoKey: newKey } } : o;
  for (const v of await listVenues()) {
    if (v.signage?.clientLogoKey === oldKey || v.rooms.some((r) => r.signage?.clientLogoKey === oldKey)) {
      await updateVenue(v.id, (venue) => ({ ...swap(venue), rooms: venue.rooms.map(swap) }));
    }
  }
  for (const e of await listEvents()) {
    if (e.clientLogoKey === oldKey) await updateEvent(e.id, (event) => ({ ...event, clientLogoKey: newKey }));
  }
  await replaceClientLogoKeyInAllProjects(oldKey, newKey);
  await replaceClientLogoKeyInAllFloorplans(oldKey, newKey);
}

/** Human-readable list of saved items that still point at a library logo key. */
export async function findLogoKeyReferences(key: string): Promise<string[]> {
  const refs: string[] = [];
  // Each kind of saved item is read side by side rather than one after another.
  const [venues, projects, floorplans, buffetMenus, events] = await Promise.all([
    listVenues(),
    listProjectLogoUsage(),
    listFloorplanLogoUsage(),
    listBuffetMenusUsingLogoKey(key),
    listEvents()
  ]);
  for (const v of venues) {
    if (v.logoKey === key || v.signage?.clientLogoKey === key) refs.push(`Venue “${v.name}”`);
    for (const r of v.rooms) {
      if (r.signage?.clientLogoKey === key) refs.push(`Sign pack for “${v.name} › ${r.name}”`);
    }
  }
  for (const item of projects) {
    if (item.venueKey === key || item.clientKey === key) refs.push(`Banqueting project “${item.name}”`);
  }
  for (const item of floorplans) {
    if (item.venueKey === key || item.clientKey === key) refs.push(`Floorplan “${item.name}”`);
  }
  for (const name of buffetMenus) refs.push(`Buffet menu “${name}”`);
  for (const e of events) if (e.clientLogoKey === key) refs.push(`Event “${e.name}”`);
  return refs;
}
