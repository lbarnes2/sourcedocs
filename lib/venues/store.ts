/**
 * Venues and their rooms, shared by every tool: one JSON file per venue, in R2 under `venues/` or on
 * disk under `data/venues/` (the same switch as the other stores).
 *
 * Tools change their own section through `updateVenue`, which reads the stored venue, applies the
 * change and writes it back, so a tool never overwrites another tool's section with a stale copy.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { assertSafeProfileId, isSafeProfileId } from "@/lib/profiles/profileId";
import { normalizeSignagePack } from "@/lib/signage/venuePack";
import { withKeyLock } from "@/lib/storage/keyedLock";
import { isR2Configured, r2DeleteObject, r2GetObjectUtf8, r2ListObjectKeys, r2PutObjectUtf8 } from "@/lib/storage/r2";
import { migrateLegacyVenues } from "@/lib/venues/migrate";
import type { Venue, VenueField, VenueRoom } from "@/types";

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

function normalizeRoom(raw: unknown): VenueRoom | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id) return null;
  const floorplan = o.floorplan && typeof o.floorplan === "object" ? (o.floorplan as VenueRoom["floorplan"]) : undefined;
  const signage = normalizeSignagePack(o.signage);
  return {
    id: o.id,
    name: text(o.name) ?? "Untitled room",
    notes: text(o.notes),
    fields: normalizeFields(o.fields),
    ...(floorplan ? { floorplan } : {}),
    ...(signage ? { signage } : {})
  };
}

/** A stored venue, tolerant of older or hand-edited files. */
export function normalizeVenue(raw: unknown): Venue | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !isSafeProfileId(o.id)) return null;
  const signage = normalizeSignagePack(o.signage);
  return {
    id: o.id,
    name: text(o.name) ?? "Untitled venue",
    logoKey: text(o.logoKey) ?? null,
    address: text(o.address),
    phone: text(o.phone),
    email: text(o.email),
    notes: text(o.notes),
    fields: normalizeFields(o.fields),
    updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : new Date(0).toISOString(),
    rooms: (Array.isArray(o.rooms) ? o.rooms : []).map(normalizeRoom).filter((r): r is VenueRoom => r != null),
    ...(signage ? { signage } : {})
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
  const saved = { ...venue, updatedAt: new Date().toISOString() };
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
