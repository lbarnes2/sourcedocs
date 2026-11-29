/**
 * One-off move from the two older venue stores into the shared one:
 * - signage venue profiles (`signage/venues/<id>.json`, or `data/signage-venues/`) become venues with a sign pack;
 * - floorplan venues (`floorplan-venues/<uuid>.json`, or `data/floorplan-venues/`) become venues whose rooms
 *   carry their floor plan templates.
 * A signage profile and a floorplan venue with the same name (ignoring case and spacing) become one venue,
 * keeping the floorplan venue's id, which plans made from its rooms refer to. The old files are left in place.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { isSafeProfileId } from "@/lib/profiles/profileId";
import { packFromLegacyProfile } from "@/lib/signage/venuePack";
import { isR2Configured, r2GetObjectUtf8, r2ListObjectKeys } from "@/lib/storage/r2";
import type { Venue, VenueRoom } from "@/types";

const SIGNAGE = { prefix: "signage/venues/", dir: path.join(process.cwd(), "data", "signage-venues") };
const FLOORPLAN = { prefix: "floorplan-venues/", dir: path.join(process.cwd(), "data", "floorplan-venues") };

async function readAll(source: { prefix: string; dir: string }): Promise<Record<string, unknown>[]> {
  const raws: (string | null)[] = [];
  if (isR2Configured()) {
    const keys = (await r2ListObjectKeys(source.prefix)).filter(
      (key) => key.endsWith(".json") && !key.slice(source.prefix.length).includes("/")
    );
    raws.push(...(await Promise.all(keys.map((key) => r2GetObjectUtf8(key)))));
  } else {
    let files: string[] = [];
    try {
      files = (await fs.readdir(source.dir)).filter((f) => f.endsWith(".json"));
    } catch {
      /* no older store */
    }
    raws.push(...(await Promise.all(files.map((f) => fs.readFile(path.join(source.dir, f), "utf8").catch(() => null)))));
  }
  const out: Record<string, unknown>[] = [];
  for (const raw of raws) {
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && typeof (parsed as { id?: unknown }).id === "string") {
        out.push(parsed as Record<string, unknown>);
      }
    } catch {
      /* skip unreadable files */
    }
  }
  return out;
}

const nameKey = (name: unknown) => (typeof name === "string" ? name.trim().replace(/\s+/g, " ").toLowerCase() : "");

function roomFromLegacyTemplate(raw: Record<string, unknown>): VenueRoom | null {
  if (typeof raw.id !== "string" || !raw.room || typeof raw.room !== "object") return null;
  return {
    id: raw.id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "Untitled room",
    notes: typeof raw.notes === "string" && raw.notes.trim() ? raw.notes.trim() : undefined,
    fields: [],
    floorplan: {
      version: typeof raw.version === "number" ? raw.version : 1,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
      room: raw.room as NonNullable<VenueRoom["floorplan"]>["room"],
      fixtures: Array.isArray(raw.fixtures) ? (raw.fixtures as NonNullable<VenueRoom["floorplan"]>["fixtures"]) : []
    }
  };
}

export async function migrateLegacyVenues(): Promise<{
  venues: Venue[];
  summary: { signageProfiles: number; floorplanVenues: number; merged: number };
}> {
  const [signage, floorplan] = await Promise.all([readAll(SIGNAGE), readAll(FLOORPLAN)]);
  const now = new Date().toISOString();
  const byName = new Map<string, Venue>();
  const venues: Venue[] = [];

  for (const raw of floorplan) {
    const id = raw.id as string;
    if (!isSafeProfileId(id)) continue;
    const rooms = (Array.isArray(raw.rooms) ? raw.rooms : [])
      .map((r) => (r && typeof r === "object" ? roomFromLegacyTemplate(r as Record<string, unknown>) : null))
      .filter((r): r is VenueRoom => r != null);
    const venue: Venue = {
      id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "Untitled venue",
      logoKey: typeof raw.logoKey === "string" && raw.logoKey ? raw.logoKey : null,
      fields: [],
      rooms,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : now
    };
    venues.push(venue);
    if (!byName.has(nameKey(venue.name))) byName.set(nameKey(venue.name), venue);
  }

  let merged = 0;
  const ids = new Set(venues.map((v) => v.id));
  for (const raw of signage) {
    const id = raw.id as string;
    if (!isSafeProfileId(id)) continue;
    const { pack, logoKey } = packFromLegacyProfile(raw);
    const match = byName.get(nameKey(raw.name));
    if (match && !match.signage) {
      match.signage = pack;
      match.logoKey ??= logoKey ?? null;
      merged += 1;
      continue;
    }
    if (ids.has(id)) continue;
    ids.add(id);
    venues.push({
      id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "Untitled venue",
      logoKey: logoKey ?? null,
      fields: [],
      rooms: [],
      signage: pack,
      updatedAt: now
    });
  }

  return { venues, summary: { signageProfiles: signage.length, floorplanVenues: floorplan.length, merged } };
}
