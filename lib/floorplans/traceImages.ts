import { promises as fs } from "node:fs";
import path from "node:path";
import { buildLogoObjectKey } from "@/lib/logos/logoObjectKey";
import { sniffRasterFormat } from "@/lib/pdf/imageFormat";
import { isR2Configured, r2DeleteObject, r2GetObjectBytes, r2PutObjectBytes } from "@/lib/storage/r2";
import type { Venue } from "@/types";

/**
 * Images kept under room templates to trace the walls over (room editor only). In R2 when it's set up,
 * otherwise under `data/` for local use. The browser turns PDFs into images and shrinks big ones first.
 */
export const TRACE_IMAGE_PREFIX = "floorplans/trace/";
const FS_DIR = path.join(process.cwd(), "data", "floorplans", "trace");

/** Kept under typical serverless request limits (Vercel caps uploads at 4.5 MB). */
export const MAX_TRACE_IMAGE_BYTES = 4 * 1024 * 1024;

function assertTraceKey(key: string): string {
  const name = key.slice(TRACE_IMAGE_PREFIX.length);
  if (!key.startsWith(TRACE_IMAGE_PREFIX) || !/^[a-z0-9-]+\.(png|jpg)$/.test(name)) throw new Error("Invalid trace image key.");
  return name;
}

export async function saveTraceImage(buffer: Buffer, originalName: string | undefined): Promise<string> {
  if (buffer.length > MAX_TRACE_IMAGE_BYTES) {
    throw new Error(`Images to trace must be at most ${MAX_TRACE_IMAGE_BYTES / (1024 * 1024)} MB.`);
  }
  const format = sniffRasterFormat(new Uint8Array(buffer));
  if (!format) throw new Error("Images to trace must be JPEG or PNG.");
  const contentType = format === "png" ? "image/png" : "image/jpeg";
  const base = (originalName?.trim() || "floor-plan").replace(/\.[^.]+$/u, "");
  const key = buildLogoObjectKey(TRACE_IMAGE_PREFIX, { contentType, originalName: `${base}${format === "png" ? ".png" : ".jpg"}` });
  const name = assertTraceKey(key);
  if (isR2Configured()) {
    await r2PutObjectBytes(key, buffer, contentType);
  } else {
    await fs.mkdir(FS_DIR, { recursive: true });
    await fs.writeFile(path.join(FS_DIR, name), buffer);
  }
  return key;
}

/** The image's bytes, or null when it's gone. */
export async function getTraceImage(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const name = assertTraceKey(key);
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

/**
 * Delete images no room in `venue` is traced over any more (a duplicated room shares its original's image).
 * Best effort: an image that can't be deleted is only wasted space.
 */
export async function deleteUnusedTraceImages(keys: string[], venue: Pick<Venue, "rooms"> | null): Promise<void> {
  const inUse = new Set(venue?.rooms.flatMap((r) => (r.floorplan?.trace ? [r.floorplan.trace.key] : [])) ?? []);
  for (const key of new Set(keys)) {
    if (inUse.has(key)) continue;
    await deleteTraceImage(key).catch((error) => console.warn("Floorplans: couldn't delete a trace image", error));
  }
}

export async function deleteTraceImage(key: string): Promise<void> {
  const name = assertTraceKey(key);
  if (isR2Configured()) await r2DeleteObject(key);
  else await fs.rm(path.join(FS_DIR, name), { force: true });
}
