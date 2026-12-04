/**
 * A saved copy of each connected campus's rooms, so the importer doesn't page through the whole campus
 * from MazeMap every time (Clifton is ~10,000 rooms across many pages). Kept in the app's own storage
 * (R2, or data/mazemap/ without it), split so each screen reads only what it needs:
 *
 *   mazemap/{link}/{campus}/index.json         buildings and their room counts, and when the copy was made
 *   mazemap/{link}/{campus}/b/{building}.json  that building's rooms and outlines
 *
 * `{link}` is a hash of the saved share link, so a different link makes its own copy (it may see other
 * rooms), and copies made with a link that's no longer saved are deleted (see `deleteMazemapCopies`).
 * The link and its view token are never written here.
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { campusRooms, type MazemapRoom } from "@/lib/mazemap/client";
import { isR2Configured, r2DeleteObject, r2GetObjectUtf8, r2ListObjectKeys, r2PutObjectUtf8 } from "@/lib/storage/r2";
import type { MazemapBuildingSummary } from "@/types/appSettings";

const PREFIX = "mazemap";
const FS_ROOT = path.join(process.cwd(), "data", PREFIX);
/** Bumped when what's saved changes shape: older copies are made again. */
const FORMAT = 1;
/** A copy older than this is refreshed in the background the next time it's read (and still used meanwhile). */
export const MAZEMAP_COPY_STALE_MS = 30 * 24 * 60 * 60 * 1000;

export interface CampusCopy {
  format: number;
  campusId: number;
  /** When the rooms were fetched from MazeMap (ISO). */
  fetchedAt: string;
  buildings: MazemapBuildingSummary[];
}

interface BuildingCopy {
  format: number;
  buildingId: number;
  fetchedAt: string;
  rooms: MazemapRoom[];
}

export const linkHash = (link: string) => createHash("sha256").update(link.trim()).digest("hex").slice(0, 16);
const campusPrefix = (link: string, campusId: number) => `${PREFIX}/${linkHash(link)}/${campusId}`;
const indexKey = (link: string, campusId: number) => `${campusPrefix(link, campusId)}/index.json`;
const buildingKey = (link: string, campusId: number, buildingId: number) => `${campusPrefix(link, campusId)}/b/${buildingId}.json`;

/* ---------- storage ---------- */

const fsPath = (key: string) => path.join(FS_ROOT, ...key.split("/").slice(1));

async function readKey(key: string): Promise<string | null> {
  if (isR2Configured()) return r2GetObjectUtf8(key);
  try {
    return await fs.readFile(fsPath(key), "utf8");
  } catch {
    return null;
  }
}

async function writeKey(key: string, body: string): Promise<void> {
  if (isR2Configured()) return r2PutObjectUtf8(key, body);
  const file = fsPath(key);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body, "utf8");
}

async function listKeys(prefix: string): Promise<string[]> {
  if (isR2Configured()) return r2ListObjectKeys(`${prefix}/`);
  const dir = fsPath(prefix);
  try {
    const files = await fs.readdir(dir, { recursive: true, withFileTypes: true });
    return files
      .filter((f) => f.isFile())
      .map((f) => `${prefix}/${path.relative(dir, path.join(f.parentPath, f.name)).split(path.sep).join("/")}`);
  } catch {
    return [];
  }
}

async function deleteKeys(keys: string[]): Promise<void> {
  if (isR2Configured()) {
    for (let i = 0; i < keys.length; i += 8) await Promise.all(keys.slice(i, i + 8).map(r2DeleteObject));
    return;
  }
  await Promise.all(keys.map((k) => fs.rm(fsPath(k), { force: true })));
}

async function readJson<T extends { format: number }>(key: string): Promise<T | null> {
  const raw = await readKey(key);
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as T;
    return data.format === FORMAT ? data : null;
  } catch {
    return null;
  }
}

/* ---------- making a copy ---------- */

/** Rounded to 7 places of a degree (about a centimetre): plenty for a room plan, and a smaller file. */
const deg = (v: number) => Math.round(v * 1e7) / 1e7;

/** Copies being made now, so two requests don't both page through MazeMap. */
const building = ((globalThis as { __mazemapCopying?: Map<string, Promise<CampusCopy>> }).__mazemapCopying ??= new Map());

/** Fetch a campus from MazeMap and save it: each building's rooms first, then the index (so an index means a whole copy). */
function makeCopy(campusId: number, link: string): Promise<CampusCopy> {
  const key = indexKey(link, campusId);
  const running = building.get(key);
  if (running) return running;
  const job = (async () => {
    const rooms = await campusRooms(campusId, link, { fresh: true });
    const fetchedAt = new Date().toISOString();
    const byBuilding = new Map<number, MazemapRoom[]>();
    for (const room of rooms) {
      const list = byBuilding.get(room.buildingId) ?? [];
      list.push({ ...room, outline: room.outline.map(([x, y]) => [deg(x), deg(y)] as [number, number]) });
      byBuilding.set(room.buildingId, list);
    }
    const entries = [...byBuilding.entries()];
    for (let i = 0; i < entries.length; i += 8) {
      await Promise.all(
        entries.slice(i, i + 8).map(([buildingId, list]) =>
          writeKey(buildingKey(link, campusId, buildingId), JSON.stringify({ format: FORMAT, buildingId, fetchedAt, rooms: list } satisfies BuildingCopy))
        )
      );
    }
    const copy: CampusCopy = {
      format: FORMAT,
      campusId,
      fetchedAt,
      buildings: entries
        .map(([id, list]) => ({ id, name: list[0].buildingName, rooms: list.length }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    };
    await writeKey(key, JSON.stringify(copy));
    // Buildings MazeMap no longer shows: their old files go.
    const keep = new Set([key, ...entries.map(([id]) => buildingKey(link, campusId, id))]);
    const old = (await listKeys(campusPrefix(link, campusId))).filter((k) => !keep.has(k));
    if (old.length) await deleteKeys(old);
    return copy;
  })();
  building.set(key, job);
  void job.finally(() => building.delete(key)).catch(() => undefined);
  return job;
}

/* ---------- reading ---------- */

/**
 * The campus's buildings, from the saved copy: made from MazeMap the first time (slow), or when
 * `refresh` is asked for. A copy over a month old is refreshed in the background and used meanwhile.
 */
export async function campusCopy(campusId: number, link: string, options: { refresh?: boolean } = {}): Promise<CampusCopy> {
  if (!options.refresh) {
    const saved = await readJson<CampusCopy>(indexKey(link, campusId));
    if (saved) {
      if (Date.now() - Date.parse(saved.fetchedAt) > MAZEMAP_COPY_STALE_MS) {
        makeCopy(campusId, link).catch((error) => console.warn("MazeMap: background refresh failed", error));
      }
      return saved;
    }
  }
  return makeCopy(campusId, link);
}

/** One building's rooms from the saved copy (making the copy first if there isn't one). Empty if the building isn't on it. */
export async function buildingCopy(campusId: number, link: string, buildingId: number): Promise<{ rooms: MazemapRoom[]; fetchedAt: string }> {
  const copy = await campusCopy(campusId, link);
  if (!copy.buildings.some((b) => b.id === buildingId)) return { rooms: [], fetchedAt: copy.fetchedAt };
  const saved = await readJson<BuildingCopy>(buildingKey(link, campusId, buildingId));
  if (saved) return { rooms: saved.rooms, fetchedAt: saved.fetchedAt };
  // The index is there but the building's file isn't (deleted by hand?): make the copy again.
  await makeCopy(campusId, link);
  const again = await readJson<BuildingCopy>(buildingKey(link, campusId, buildingId));
  return { rooms: again?.rooms ?? [], fetchedAt: again?.fetchedAt ?? copy.fetchedAt };
}

/**
 * Delete saved copies made with any link other than `keepLink` (all of them when it's null): called when
 * MazeMap is disconnected or connected with a different link, so rooms only an old link could see don't stay.
 */
export async function deleteMazemapCopies(keepLink: string | null): Promise<void> {
  const keep = keepLink ? `${PREFIX}/${linkHash(keepLink)}/` : null;
  const keys = (await listKeys(PREFIX)).filter((k) => !keep || !k.startsWith(keep));
  if (keys.length) await deleteKeys(keys);
  if (!isR2Configured()) {
    // Tidy empty folders left behind.
    const dirs = await fs.readdir(FS_ROOT).catch(() => [] as string[]);
    await Promise.all(dirs.filter((d) => !keep || `${PREFIX}/${d}/` !== keep).map((d) => fs.rm(path.join(FS_ROOT, d), { recursive: true, force: true })));
  }
}
