/**
 * Venues and their rooms, shared by every tool: one JSON file per venue, in R2 under `venues/` or on
 * disk under `data/venues/` (the same switch as the other stores).
 *
 * Tools change their own section through `updateVenue`, which reads the stored venue, applies the
 * change and writes it back, so a tool never overwrites another tool's section with a stale copy.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { currentSavedBy, readSavedBy } from "@/lib/auth/savedBy";
import { assertSafeProfileId, isSafeProfileId } from "@/lib/profiles/profileId";
import { normalizeSignagePack } from "@/lib/signage/venuePack";
import { withKeyLock } from "@/lib/storage/keyedLock";
import { isR2Configured, r2DeleteObject, r2GetObjectUtf8, r2ListObjectKeys, r2PutObjectUtf8 } from "@/lib/storage/r2";
import { migrateLegacyVenues } from "@/lib/venues/migrate";
import { VENUE_PHOTO_KEY_PATTERN } from "@/lib/venues/photoKey";
import { photoAnnotationSchema } from "@/lib/validation/photoAnnotationSchemas";
import type { PhotoAnnotation, Venue, VenueField, VenueFloorplan, VenueMapPosition, VenueMazemapAnchor, VenuePhoto, VenueRoom } from "@/types";

const PREFIX = "venues/";
const DIR = path.join(process.cwd(), "data", "venues");

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeFields(raw: unknown): VenueField[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === "object")
    .map((f) => ({
      id: typeof f.id === "string" && f.id ? f.id : crypto.randomUUID(),
      label: typeof f.label === "string" ? f.label : "",
      value: typeof f.value === "string" ? f.value : ""
    }));
}

/** Spread into a photo: `annotations` only when there are some. One that can't be read is left out. */
function annotationsOf(raw: unknown): { annotations?: PhotoAnnotation[] } {
  if (!Array.isArray(raw)) return {};
  const annotations = raw.flatMap((a) => {
    const parsed = photoAnnotationSchema.safeParse(a);
    return parsed.success ? [parsed.data] : [];
  });
  return annotations.length ? { annotations } : {};
}

function normalizePhotos(raw: unknown): VenuePhoto[] {
  if (!Array.isArray(raw)) return [];
  const size = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 1);
  return raw
    .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === "object")
    .filter((p) => typeof p.key === "string" && VENUE_PHOTO_KEY_PATTERN.test(p.key))
    .map((p) => {
      const caption = text(p.caption);
      return {
        id: typeof p.id === "string" && p.id ? p.id : crypto.randomUUID(),
        key: p.key as string,
        ...(caption ? { caption } : {}),
        width: size(p.width),
        height: size(p.height),
        ...annotationsOf(p.annotations)
      };
    });
}

/** Spread into a venue or room: `photos` only when there are some. */
function photosOf(raw: unknown): { photos?: VenuePhoto[] } {
  const photos = normalizePhotos(raw);
  return photos.length ? { photos } : {};
}

function normalizeMapPosition(raw: unknown): VenueMapPosition | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.floorId !== "string" || !o.floorId) return undefined;
  if (typeof o.x !== "number" || !Number.isFinite(o.x) || typeof o.y !== "number" || !Number.isFinite(o.y)) return undefined;
  return { floorId: o.floorId, x: o.x, y: o.y };
}

function normalizeMazemapAnchor(raw: unknown): VenueMazemapAnchor | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const keys = ["lon", "lat", "angle", "x", "y"] as const;
  if (!keys.every((k) => typeof o[k] === "number" && Number.isFinite(o[k]))) return undefined;
  return { lon: o.lon as number, lat: o.lat as number, angle: o.angle as number, x: o.x as number, y: o.y as number };
}

/** The venue map's floors and wall thickness, or undefined until the map has been saved. */
function normalizeVenueFloorplan(raw: unknown): VenueFloorplan | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const floors = (Array.isArray(o.floors) ? o.floors : [])
    .filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === "object" && typeof (f as Record<string, unknown>).id === "string")
    .map((f) => ({ id: f.id as string, name: text(f.name) ?? "Untitled floor" }));
  if (!floors.length) return undefined;
  const t = typeof o.wallThicknessM === "number" && Number.isFinite(o.wallThicknessM) ? o.wallThicknessM : 0.3;
  const mazemap = normalizeMazemapAnchor(o.mazemap);
  return { wallThicknessM: Math.min(2, Math.max(0, t)), floors, ...(mazemap ? { mazemap } : {}) };
}

function normalizeRoom(raw: unknown): VenueRoom | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id) return null;
  let floorplan = o.floorplan && typeof o.floorplan === "object" ? (o.floorplan as VenueRoom["floorplan"]) : undefined;
  if (floorplan) {
    const { mapPosition, ...rest } = floorplan;
    const position = normalizeMapPosition(mapPosition);
    floorplan = position ? { ...rest, mapPosition: position } : rest;
  }
  const signage = normalizeSignagePack(o.signage);
  const formerIds = Array.isArray(o.formerIds) ? o.formerIds.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
  return {
    id: o.id,
    ...(formerIds.length ? { formerIds } : {}),
    name: text(o.name) ?? "Untitled room",
    notes: text(o.notes),
    fields: normalizeFields(o.fields),
    ...photosOf(o.photos),
    ...(floorplan ? { floorplan } : {}),
    ...(signage ? { signage } : {})
  };
}

function updatedByOf(value: unknown): { updatedBy?: Venue["updatedBy"] } {
  const updatedBy = readSavedBy(value);
  return updatedBy ? { updatedBy } : {};
}

/** A stored venue, tolerant of older or hand-edited files. */
export function normalizeVenue(raw: unknown): Venue | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !isSafeProfileId(o.id)) return null;
  const signage = normalizeSignagePack(o.signage);
  const floorplan = normalizeVenueFloorplan(o.floorplan);
  return {
    id: o.id,
    name: text(o.name) ?? "Untitled venue",
    logoKey: text(o.logoKey) ?? null,
    address: text(o.address),
    phone: text(o.phone),
    email: text(o.email),
    notes: text(o.notes),
    fields: normalizeFields(o.fields),
    ...photosOf(o.photos),
    updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : new Date(0).toISOString(),
    ...updatedByOf(o.updatedBy),
    rooms: (Array.isArray(o.rooms) ? o.rooms : []).map(normalizeRoom).filter((r): r is VenueRoom => r != null),
    ...(signage ? { signage } : {}),
    ...(floorplan ? { floorplan } : {})
  };
}

/* ---------- raw storage ---------- */

async function readRaw(id: string): Promise<string | null> {
  assertSafeProfileId(id);
  if (isR2Configured()) return r2GetObjectUtf8(`${PREFIX}${id}.json`);
  try {
    return await fs.readFile(path.join(DIR, `${id}.json`), "utf8");
  } catch {
    return null;
  }
}

async function writeRaw(id: string, body: string): Promise<void> {
  assertSafeProfileId(id);
  if (isR2Configured()) return r2PutObjectUtf8(`${PREFIX}${id}.json`, body);
  await fs.mkdir(DIR, { recursive: true });
  await fs.writeFile(path.join(DIR, `${id}.json`), body, "utf8");
}

async function listIds(): Promise<string[]> {
  let names: string[];
  if (isR2Configured()) {
    names = (await r2ListObjectKeys(PREFIX)).map((key) => key.slice(PREFIX.length)).filter((name) => !name.includes("/"));
  } else {
    try {
      names = await fs.readdir(DIR);
    } catch {
      names = [];
    }
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .filter((id) => isSafeProfileId(id) && !id.startsWith("__"));
}

/** Marker kept beside the venues once the older signage and floorplan venues have been brought in. */
const MIGRATION_MARKER = "__migrated";

let migration: Promise<void> | null = null;

/** Brings in the older signage profiles and floorplan venues once, the first time venues are read. */
function ensureMigrated(): Promise<void> {
  migration ??= (async () => {
    if (await readRaw(MIGRATION_MARKER)) return;
    const existing = new Set(await listIds());
    const result = await migrateLegacyVenues();
    for (const venue of result.venues) {
      if (!existing.has(venue.id)) await writeRaw(venue.id, JSON.stringify(venue, null, 2));
    }
    await writeRaw(MIGRATION_MARKER, JSON.stringify({ migratedAt: new Date().toISOString(), ...result.summary }, null, 2));
  })().catch((error) => {
    // Try again on the next request rather than leaving venues half-migrated for the process's life.
    migration = null;
    throw error;
  });
  return migration;
}

/* ---------- public API ---------- */

export async function getVenue(id: string): Promise<Venue | null> {
  await ensureMigrated();
  const raw = await readRaw(id);
  if (!raw) return null;
  try {
    return normalizeVenue(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function listVenues(): Promise<Venue[]> {
  await ensureMigrated();
  const venues = await Promise.all((await listIds()).map(getVenue));
  return venues
    .filter((v): v is Venue => v != null)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

async function writeVenue(venue: Venue): Promise<Venue> {
  const saved: Venue = { ...venue, updatedAt: new Date().toISOString(), ...updatedByOf(await currentSavedBy()) };
  await writeRaw(venue.id, JSON.stringify(saved, null, 2));
  return saved;
}

export async function createVenue(fields: { name: string; logoKey?: string | null }): Promise<Venue> {
  await ensureMigrated();
  return writeVenue({ id: crypto.randomUUID(), name: fields.name, logoKey: fields.logoKey ?? null, fields: [], rooms: [], updatedAt: "" });
}

/** Read the stored venue, change it, and save the result. Throws when the venue doesn't exist. */
export async function updateVenue(id: string, change: (venue: Venue) => Venue): Promise<Venue> {
  return withKeyLock(`venue:${id}`, async () => {
    const venue = await getVenue(id);
    if (!venue) throw new Error("Venue not found.");
    const next = change(venue);
    if (next.id !== venue.id) throw new Error("A venue's id can't change.");
    return writeVenue(next);
  });
}

export async function deleteVenue(id: string): Promise<void> {
  assertSafeProfileId(id);
  await withKeyLock(`venue:${id}`, async () => {
    if (isR2Configured()) await r2DeleteObject(`${PREFIX}${id}.json`);
    else await fs.rm(path.join(DIR, `${id}.json`), { force: true });
  });
}
