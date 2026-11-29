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

export async function replaceVenueLogoKeyAfterRename(oldKey: string, newKey: string): Promise<void> {
  for (const v of await listVenues()) {
    if (v.logoKey === oldKey) await updateVenue(v.id, (venue) => ({ ...venue, logoKey: newKey }));
  }
  await replaceVenueLogoKeyInAllProjects(oldKey, newKey);
  await replaceVenueLogoKeyInAllFloorplans(oldKey, newKey);
  await replaceVenueLogoKeyInAllBuffetMenus(oldKey, newKey);
}

export async function replaceClientLogoKeyAfterRename(oldKey: string, newKey: string): Promise<void> {
  for (const v of await listVenues()) {
    if (v.signage?.clientLogoKey === oldKey) {
      await updateVenue(v.id, (venue) => (venue.signage ? { ...venue, signage: { ...venue.signage, clientLogoKey: newKey } } : venue));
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
