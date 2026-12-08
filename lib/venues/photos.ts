/**
 * Photos of venues and rooms: in R2 under `venue-photos/` when it's set up, otherwise under
 * `data/venue-photos/` for local use. The browser shrinks them before upload (`photoFile.ts`), so they
 * arrive as modest JPEGs. A venue or room only refers to a photo by key: images nothing refers to any
 * more are deleted when the venue is saved.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { sniffRasterFormat } from "@/lib/pdf/imageFormat";
import { isR2Configured, r2DeleteObject, r2GetObjectBytes, r2PutObjectBytes } from "@/lib/storage/r2";
import { VENUE_PHOTO_KEY_PATTERN, VENUE_PHOTO_PREFIX } from "@/lib/venues/photoKey";
import type { Venue } from "@/types";

export { VENUE_PHOTO_KEY_PATTERN, VENUE_PHOTO_PREFIX };
const FS_DIR = path.join(process.cwd(), "data", "venue-photos");

/** Photos arrive already shrunk (well under 1 MB); this only stops anything silly. */
export const MAX_VENUE_PHOTO_BYTES = 3 * 1024 * 1024;

function assertPhotoKey(key: string): string {
  if (!VENUE_PHOTO_KEY_PATTERN.test(key)) throw new Error("Invalid photo key.");
  return key.slice(VENUE_PHOTO_PREFIX.length);
}

export async function saveVenuePhoto(buffer: Buffer): Promise<string> {
  if (buffer.length > MAX_VENUE_PHOTO_BYTES) {
    throw new Error(`Photos must be at most ${MAX_VENUE_PHOTO_BYTES / (1024 * 1024)} MB.`);
  }
  const format = sniffRasterFormat(new Uint8Array(buffer));
  if (!format) throw new Error("Photos must be JPEG or PNG.");
  const key = `${VENUE_PHOTO_PREFIX}${crypto.randomUUID()}.${format === "png" ? "png" : "jpg"}`;
  const name = assertPhotoKey(key);
  if (isR2Configured()) {
    await r2PutObjectBytes(key, buffer, format === "png" ? "image/png" : "image/jpeg");
  } else {
    await fs.mkdir(FS_DIR, { recursive: true });
    await fs.writeFile(path.join(FS_DIR, name), buffer);
  }
  return key;
}

/** The photo's bytes, or null when it's gone. */
export async function getVenuePhoto(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const name = assertPhotoKey(key);
  const contentType = name.endsWith(".png") ? "image/png" : "image/jpeg";
  if (isR2Configured()) {
    const got = await r2GetObjectBytes(key);
    return got ? { bytes: new Uint8Array(got.body), contentType } : null;
  }
  try {
    return { bytes: new Uint8Array(await fs.readFile(path.join(FS_DIR, name))), contentType };
  } catch {
    return null;
  }
}

async function deleteVenuePhoto(key: string): Promise<void> {
  const name = assertPhotoKey(key);
  if (isR2Configured()) await r2DeleteObject(key);
  else await fs.rm(path.join(FS_DIR, name), { force: true });
}

/** Every photo key a venue refers to, its rooms' included. */
export function venuePhotoKeys(venue: Pick<Venue, "photos" | "rooms"> | null | undefined): string[] {
  if (!venue) return [];
  return [...(venue.photos ?? []), ...venue.rooms.flatMap((r) => r.photos ?? [])].map((p) => p.key);
}

/**
 * Delete the photos among `keys` that `venue` no longer refers to (a duplicated room shares its
 * original's photos). Best effort: a photo that can't be deleted is only wasted space.
 */
export async function deleteUnusedVenuePhotos(keys: string[], venue: Pick<Venue, "photos" | "rooms"> | null): Promise<void> {
  const inUse = new Set(venuePhotoKeys(venue));
  for (const key of new Set(keys)) {
    if (inUse.has(key) || !VENUE_PHOTO_KEY_PATTERN.test(key)) continue;
    await deleteVenuePhoto(key).catch((error) => console.warn("Venues: couldn't delete a photo", error));
  }
}
