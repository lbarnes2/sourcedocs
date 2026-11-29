import { listBuffetMenusUsingLogoKey, replaceVenueLogoKeyInAllBuffetMenus } from "@/lib/buffetMenu/savedR2";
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
import { isR2Configured } from "@/lib/storage/r2";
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
  await replaceClientLogoKeyInAllProjects(oldKey, newKey);
  await replaceClientLogoKeyInAllFloorplans(oldKey, newKey);
}

/** Human-readable list of saved items that still point at a library logo key. */
export async function findLogoKeyReferences(key: string): Promise<string[]> {
  const refs: string[] = [];
  for (const v of await listVenues()) {
    if (v.logoKey === key || v.signage?.clientLogoKey === key) refs.push(`Venue “${v.name}”`);
    for (const r of v.rooms) {
      if (r.signage?.clientLogoKey === key) refs.push(`Sign pack for “${v.name} › ${r.name}”`);
    }
  }
  for (const item of await listProjectLogoUsage()) {
    if (item.venueKey === key || item.clientKey === key) refs.push(`Banqueting project “${item.name}”`);
  }
  for (const item of await listFloorplanLogoUsage()) {
    if (item.venueKey === key || item.clientKey === key) refs.push(`Floorplan “${item.name}”`);
  }
  if (isR2Configured()) {
    for (const name of await listBuffetMenusUsingLogoKey(key)) refs.push(`Buffet menu “${name}”`);
  }
  return refs;
}
