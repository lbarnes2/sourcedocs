/** What a floorplan prints with besides itself: its guest list and its venues' room names and floors. */
import { buildTableGuests, type TableGuestMap } from "@/lib/floorplans/guests";
import { isValidProjectUuid } from "@/lib/projects/projectKeys";
import { getProject } from "@/lib/projects/store";
import { getVenue, listVenues } from "@/lib/venues/store";
import { roomNamesOf } from "@/lib/floorplans/roomTemplates";
import type { RoomNames } from "@/lib/floorplans/spaces";
import { planRoomFloors, type RoomFloors } from "@/lib/floorplans/floors";
import { floorplanVenueOf } from "@/lib/floorplans/venueRooms";
import type { FloorplanDocument, Venue } from "@/types";

/** Guest counts are optional extras: a missing or unreadable project just prints without them. */
export async function loadTableGuests(projectId: string | null | undefined): Promise<TableGuestMap | null> {
  if (!projectId || !isValidProjectUuid(projectId)) return null;
  try {
    const project = await getProject(projectId);
    return project ? buildTableGuests(project.guests) : null;
  } catch {
    return null;
  }
}

/**
 * The venues the plan's rooms came from: their room names label doors ("To Atrium"), and their maps say
 * which floor each room is on. Optional extras: a venue that can't be read just leaves them out.
 */
export async function loadPlanVenues(doc: FloorplanDocument): Promise<{ roomNames: RoomNames | null; roomFloors: RoomFloors | null }> {
  const perFloor = Boolean(doc.print?.pagePerFloor);
  const venueIds = new Set<string>();
  for (const o of doc.objects) {
    if (o.type !== "room" || !o.source) continue;
    if (perFloor || o.openings?.some((g) => g.leadsTo && g.leadsTo !== "outside")) venueIds.add(o.source.venueId);
  }
  if (!venueIds.size) return { roomNames: null, roomFloors: null };
  const venues = (
    await Promise.all(
      [...venueIds].map(async (id) => {
        try {
          return await getVenue(id);
        } catch {
          return null;
        }
      })
    )
  ).filter((v): v is Venue => v != null);
  // A room whose venue was merged into another (or that was combined into another room) is found by its
  // id in the other venues.
  const known = new Set(venues.flatMap((v) => v.rooms.flatMap((r) => [r.id, ...(r.formerIds ?? [])])));
  const lost = doc.objects.some((o) => o.type === "room" && o.source && !known.has(o.source.templateId));
  const all = lost ? await listVenues().catch(() => venues) : venues;
  const plan = all.map(floorplanVenueOf);
  return { roomNames: roomNamesOf(plan) as RoomNames, roomFloors: perFloor ? planRoomFloors(doc.objects, plan) : null };
}
