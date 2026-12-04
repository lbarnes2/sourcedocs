/**
 * MazeMap (campus indoor maps), read on the server. Only MazeMap's open data is used: the campuses a
 * share link opens and the rooms each campus shares publicly. Rooms a campus keeps to signed-in users
 * aren't in it, and nothing here signs in.
 */
import type { MazemapCampus } from "@/types/appSettings";

const API = "https://api.mazemap.com/api";
/** Hosts a pasted link may point at. Short links are followed only while they stay on these. */
const LINK_HOSTS = new Set(["link.mazemap.com", "use.mazemap.com", "mazemap.com", "www.mazemap.com"]);
const TIMEOUT_MS = 20_000;
const ROOMS_TTL_MS = 10 * 60 * 1000;
/** MazeMap hands back pages of up to this many points of interest. */
const PAGE = 2000;
const MAX_PAGES = 25;

/** Room kinds worth bringing in: rooms and open areas (corridors, foyers). Stairs and lifts aren't. */
const ROOM_KINDS = new Set(["room", "circulation_room"]);

export class MazemapError extends Error {}

async function getJson<T>(url: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "events-collateral floorplans" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch {
    throw new MazemapError("MazeMap didn't answer. Try again in a minute.");
  }
  if (res.status === 404) throw new MazemapError("MazeMap doesn't know that campus.");
  if (!res.ok) throw new MazemapError(`MazeMap answered with an error (${res.status}).`);
  try {
    return (await res.json()) as T;
  } catch {
    throw new MazemapError("MazeMap sent something that isn't map data.");
  }
}

/* ---------- connecting ---------- */

export interface MazemapConnection {
  config?: string;
  campuses: MazemapCampus[];
}

function allowedUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && LINK_HOSTS.has(url.hostname.toLowerCase()) ? url : null;
  } catch {
    return null;
  }
}

/** Follow a short link (link.mazemap.com/…) to the map address it stands for, without leaving MazeMap. */
async function resolveShortLink(url: URL): Promise<URL> {
  let current = url;
  for (let hop = 0; hop < 4 && current.hostname.toLowerCase() === "link.mazemap.com"; hop += 1) {
    let res: Response;
    try {
      res = await fetch(current, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new MazemapError("MazeMap didn't answer. Try again in a minute.");
    }
    const location = res.headers.get("location");
    if (!location) throw new MazemapError("That MazeMap link doesn't lead anywhere. Check it opens in a browser.");
    const next = allowedUrl(new URL(location, current).toString());
    if (!next) throw new MazemapError("That link leads away from MazeMap.");
    current = next;
  }
  return current;
}

/** The map settings in a MazeMap address: they can be in the query or after the #. */
function mapParams(url: URL): URLSearchParams {
  const out = new URLSearchParams(url.search);
  const hash = url.hash.replace(/^#/, "");
  if (hash) for (const [k, v] of new URLSearchParams(hash)) if (!out.has(k)) out.set(k, v);
  return out;
}

const CONFIG_RE = /^[A-Za-z0-9_.-]{1,100}$/;

async function campusById(id: number): Promise<MazemapCampus> {
  const campus = await getJson<{ campusId?: number; name?: string }>(`${API}/campus/${id}/?srid=4326`);
  if (typeof campus.campusId !== "number") throw new MazemapError("MazeMap doesn't know that campus.");
  return { id: campus.campusId, name: campus.name?.trim() || `Campus ${campus.campusId}` };
}

async function campusCollection(config: string): Promise<MazemapCampus[] | null> {
  try {
    const data = await getJson<{ campuses?: Array<{ campusId?: number; name?: string }> }>(
      `${API}/campuscollection/${encodeURIComponent(config)}/?withcampuses=true`
    );
    const campuses = (data.campuses ?? [])
      .filter((c): c is { campusId: number; name?: string } => typeof c.campusId === "number")
      .map((c) => ({ id: c.campusId, name: c.name?.trim() || `Campus ${c.campusId}` }));
    return campuses.length ? campuses : null;
  } catch (error) {
    // A config name that isn't a campus collection: fall back to the campus in the link.
    if (error instanceof MazemapError) return null;
    throw error;
  }
}

/**
 * Work out which campuses a pasted MazeMap link (or campus number) opens: a short link, a
 * use.mazemap.com address with a config (a set of campuses) or a campusid, or a bare campus number.
 */
export async function connectMazemap(input: string): Promise<MazemapConnection> {
  const text = input.trim();
  if (/^\d{1,9}$/.test(text)) return { campuses: [await campusById(Number(text))] };
  const pasted = allowedUrl(text.startsWith("http") ? text : `https://${text}`);
  if (!pasted) throw new MazemapError("Paste a MazeMap link: one starting https://link.mazemap.com or https://use.mazemap.com.");
  const url = await resolveShortLink(pasted);
  const params = mapParams(url);
  const config = params.get("config") ?? undefined;
  const campusIds = [params.get("campusid"), ...(params.get("campuses")?.split(",") ?? [])]
    .map((v) => (v && /^\d{1,9}$/.test(v.trim()) ? Number(v.trim()) : null))
    .filter((v): v is number => v != null);
  if (config && CONFIG_RE.test(config)) {
    const campuses = await campusCollection(config);
    if (campuses) return { config, campuses };
  }
  if (campusIds.length) {
    const campuses = await Promise.all([...new Set(campusIds)].slice(0, 20).map(campusById));
    return { campuses };
  }
  throw new MazemapError("That link doesn't say which campus to open. Open your map at the campus you want and share that link.");
}

/* ---------- rooms ---------- */

/** A room MazeMap shares publicly: its outline (longitude, latitude) and where it is. */
export interface MazemapRoom {
  poiId: number;
  name: string;
  kind: string;
  buildingId: number;
  buildingName: string;
  floorId: number;
  floorName: string;
  /** MazeMap's floor height order (higher is further up). */
  z: number;
  capacity?: number;
  outline: Array<[number, number]>;
}

interface RawPoi {
  poiId?: number;
  kind?: string;
  geometry?: { type?: string; coordinates?: unknown };
  buildingId?: number | null;
  buildingName?: string | null;
  floorId?: number | null;
  floorName?: string | null;
  z?: number | null;
  title?: string | null;
  identifier?: string | null;
  peopleCapacity?: number | null;
  deleted?: boolean;
}

function toRoom(p: RawPoi): MazemapRoom | null {
  if (typeof p.poiId !== "number" || p.deleted || !ROOM_KINDS.has(p.kind ?? "")) return null;
  if (p.geometry?.type !== "Polygon" || !Array.isArray(p.geometry.coordinates)) return null;
  if (typeof p.buildingId !== "number" || typeof p.floorId !== "number") return null;
  // The outer ring only: holes (a courtyard, a lift shaft) aren't something a room plan can show.
  const ring = (p.geometry.coordinates[0] as unknown[] | undefined) ?? [];
  const outline = ring
    .filter((c): c is [number, number] => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]))
    .map((c) => [c[0], c[1]] as [number, number]);
  if (outline.length < 4) return null;
  const name = p.title?.trim() || p.identifier?.trim() || `Room ${p.poiId}`;
  return {
    poiId: p.poiId,
    name,
    kind: p.kind!,
    buildingId: p.buildingId,
    buildingName: p.buildingName?.trim() || "Unnamed building",
    floorId: p.floorId,
    floorName: p.floorName?.trim() || "?",
    z: typeof p.z === "number" ? p.z : 0,
    ...(typeof p.peopleCapacity === "number" && p.peopleCapacity > 0 ? { capacity: p.peopleCapacity } : {}),
    outline
  };
}

const roomsCache = new Map<number, { at: number; rooms: Promise<MazemapRoom[]> }>();

async function loadCampusRooms(campusId: number): Promise<MazemapRoom[]> {
  const out: MazemapRoom[] = [];
  let fromId = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data = await getJson<{ pois?: RawPoi[] }>(`${API}/campus/${campusId}/pois/?fromid=${fromId}&srid=4326`);
    const pois = data.pois ?? [];
    for (const p of pois) {
      const room = toRoom(p);
      if (room) out.push(room);
    }
    if (pois.length < PAGE) break;
    const last = Math.max(...pois.map((p) => p.poiId ?? 0));
    if (!(last > fromId)) break;
    fromId = last + 1;
  }
  return out;
}

/** Every room a campus shares publicly. Kept for ten minutes, so picking rooms doesn't ask MazeMap each time. */
export function campusRooms(campusId: number): Promise<MazemapRoom[]> {
  const hit = roomsCache.get(campusId);
  if (hit && Date.now() - hit.at < ROOMS_TTL_MS) return hit.rooms;
  const rooms = loadCampusRooms(campusId);
  roomsCache.set(campusId, { at: Date.now(), rooms });
  rooms.catch(() => roomsCache.delete(campusId));
  return rooms;
}
