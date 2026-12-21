/**
 * Saving a venue that changed since the page loaded it: an iPad left open on a site visit, say, and a
 * laptop. The page sends its details as they are now and as they were when it loaded them (`base`), so
 * only what was changed on that page is saved, and everything else stays as stored. Something changed in
 * both places takes the page's version. Safe to import anywhere.
 */
import type { VenueDetails, VenuePhoto, VenueRoomDetails } from "@/types";

type Room = VenueRoomDetails;
type Details = Omit<VenueDetails, "id"> & { rooms: Room[] };

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** `mine` for each key that was changed on the page, `stored` for the rest. */
function pick<T extends object, K extends keyof T>(keys: readonly K[], stored: Pick<T, K>, base: Pick<T, K>, mine: Pick<T, K>): Pick<T, K> {
  return Object.fromEntries(keys.map((k) => [k, same(mine[k], base[k]) ? stored[k] : mine[k]])) as Pick<T, K>;
}

/** Photo by photo: ones added elsewhere stay, ones removed elsewhere go (their image has been deleted). */
export function mergePhotoEdits(stored: VenuePhoto[] = [], base: VenuePhoto[] = [], mine: VenuePhoto[] = []): VenuePhoto[] {
  if (same(mine, base)) return stored;
  if (same(stored, base)) return mine;
  const find = (list: VenuePhoto[], id: string) => list.find((p) => p.id === id);
  const edited = (p: VenuePhoto): VenuePhoto | null => {
    const was = find(base, p.id);
    const now = find(stored, p.id);
    if (!was) return p;
    return now ? { ...now, ...pick<VenuePhoto, "caption" | "annotations">(["caption", "annotations"], now, was, p) } : null;
  };
  const known = (list: VenuePhoto[], other: VenuePhoto[]) => list.filter((p) => find(other, p.id)).map((p) => p.id);
  const reordered = !same(known(mine, base), known(base, mine));
  const out: VenuePhoto[] = [];
  if (reordered) {
    out.push(...mine.flatMap((p) => edited(p) ?? []));
    out.push(...stored.filter((p) => !find(base, p.id) && !find(mine, p.id)));
  } else {
    // Removed on this page: in `base`, not in `mine`.
    for (const p of stored) {
      const own = find(mine, p.id);
      if (own) out.push(edited(own) ?? p);
      else if (!find(base, p.id)) out.push(p);
    }
    out.push(...mine.filter((p) => !find(base, p.id) && !find(stored, p.id)));
  }
  return out;
}

const DETAIL_KEYS = ["name", "logoKey", "address", "phone", "email", "notes", "fields"] as const;
const ROOM_KEYS = ["name", "notes", "fields"] as const;

/** The page's rooms, in its order, with whatever it didn't change as stored. Rooms only stored aren't included. */
export function mergeVenueEdits<R extends Room, D extends Omit<Details, "rooms"> & { rooms: R[] }>(stored: Details, base: Details, mine: D): D {
  return {
    ...mine,
    ...pick<Details, (typeof DETAIL_KEYS)[number]>(DETAIL_KEYS, stored, base, mine),
    photos: mergePhotoEdits(stored.photos, base.photos, mine.photos),
    rooms: mine.rooms.map((room) => {
      const was = base.rooms.find((r) => r.id === room.id);
      const now = stored.rooms.find((r) => r.id === room.id);
      if (!was || !now) return room;
      return { ...room, ...pick<Room, (typeof ROOM_KEYS)[number]>(ROOM_KEYS, now, was, room), photos: mergePhotoEdits(now.photos, was.photos, room.photos) };
    })
  };
}
