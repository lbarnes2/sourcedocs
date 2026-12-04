/**
 * MazeMap (campus indoor maps), read on the server. A share link can carry a view token: it's sent with
 * each request the way MazeMap's own web app sends it, so the rooms the link shows can be brought in.
 * Nothing here signs in, so areas MazeMap keeps to signed-in users (residences, say) are never seen.
 *
 * The token isn't stored: it's read from the saved link when needed, and kept in memory for a while.
 */
import type { MazemapCampus } from "@/types/appSettings";

const API = "https://api.mazemap.com/api";
/** Hosts a pasted link may point at. Short links are followed only while they stay on these. */
const LINK_HOSTS = new Set(["link.mazemap.com", "use.mazemap.com", "mazemap.com", "www.mazemap.com"]);
const TIMEOUT_MS = 20_000;
const ROOMS_TTL_MS = 10 * 60 * 1000;
/** Pause between pages of a campus, so a big campus isn't asked for all at once. */
const PAGE_PAUSE_MS = 400;
/** When MazeMap says it's busy, wait this long (unless it says otherwise) and try once more. */
const BUSY_WAIT_MS = 5_000;
/** MazeMap hands back pages of up to this many points of interest. */
const PAGE = 2000;
const MAX_PAGES = 60;

/** Room kinds worth bringing in: rooms and open areas (corridors, foyers). Stairs and lifts aren't. */
const ROOM_KINDS = new Set(["room", "circulation_room"]);

export class MazemapError extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** GET from MazeMap's API, with the share link's view token when there is one (as MazeMap's web app sends it). */
async function getJson<T>(url: string, viewToken?: string | null): Promise<T> {
  const target = viewToken ? `${url}${url.includes("?") ? "&" : "?"}view_request=${encodeURIComponent(viewToken)}` : url;
  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "events-collateral floorplans" };
  if (viewToken) headers.Authorization = `Bearer ${viewToken}`;
  let res: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      res = await fetch(target, { headers, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new MazemapError("MazeMap didn't answer. Try again in a minute.");
    }
    if (res.status !== 429 || attempt > 0) break;
    const after = Number(res.headers.get("retry-after"));
    await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 30) * 1000 : BUSY_WAIT_MS);
  }
  if (!res) throw new MazemapError("MazeMap didn't answer. Try again in a minute.");
  if (res.status === 429) throw new MazemapError("MazeMap is busy. Try again in a minute or two.");
  if (res.status === 401 || res.status === 403) throw new MazemapError("MazeMap turned the link down. Check it still opens the map, or connect a new link in Settings.");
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
  /** Whether the link carries a view token, so rooms it shows beyond the public ones can be brought in. */
  hasViewToken: boolean;
}

const TOKEN_RE = /^[A-Za-z0-9._~-]{8,512}$/;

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
/** A link's map settings: the short link followed, then the query and # read. Null for a bare campus number. */
async function linkParams(input: string): Promise<URLSearchParams | null> {
  const text = input.trim();
  if (/^\d{1,9}$/.test(text)) return null;
  const pasted = allowedUrl(text.startsWith("http") ? text : `https://${text}`);
  if (!pasted) throw new MazemapError("Paste a MazeMap link: one starting https://link.mazemap.com or https://use.mazemap.com.");
  return mapParams(await resolveShortLink(pasted));
}

function tokenOf(params: URLSearchParams | null): string | null {
  const token = params?.get("view_access_token")?.trim();
  return token && TOKEN_RE.test(token) ? token : null;
}

/**
 * Kept on globalThis, so every route shares them and the dev server's reloads don't empty them (a campus
 * can take half a minute to page through at a polite pace).
 */
const caches = ((globalThis as { __mazemapCaches?: MazemapCaches }).__mazemapCaches ??= {
  tokens: new Map(),
  rooms: new Map()
});

interface MazemapCaches {
  tokens: Map<string, { at: number; token: Promise<string | null> }>;
  rooms: Map<string, { at: number; rooms: Promise<MazemapRoom[]> }>;
}

const tokenCache = caches.tokens;

/** The view token in a saved link (following a short link if need be), kept for ten minutes. */
export function viewTokenFor(link: string): Promise<string | null> {
  const hit = tokenCache.get(link);
  if (hit && Date.now() - hit.at < ROOMS_TTL_MS) return hit.token;
  const token = linkParams(link).then(tokenOf);
  tokenCache.set(link, { at: Date.now(), token });
  token.catch(() => tokenCache.delete(link));
  return token;
}

export async function connectMazemap(input: string): Promise<MazemapConnection> {
  const params = await linkParams(input);
  if (!params) return { campuses: [await campusById(Number(input.trim()))], hasViewToken: false };
  const hasViewToken = tokenOf(params) != null;
  const config = params.get("config") ?? undefined;
  const campusIds = [params.get("campusid"), ...(params.get("campuses")?.split(",") ?? [])]
    .map((v) => (v && /^\d{1,9}$/.test(v.trim()) ? Number(v.trim()) : null))
    .filter((v): v is number => v != null);
  if (config && CONFIG_RE.test(config)) {
    const campuses = await campusCollection(config);
    if (campuses) return { config, campuses, hasViewToken };
  }
  if (campusIds.length) {
    const campuses = await Promise.all([...new Set(campusIds)].slice(0, 20).map(campusById));
    return { campuses, hasViewToken };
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

const roomsCache = caches.rooms;

async function loadCampusRooms(campusId: number, viewToken: string | null): Promise<MazemapRoom[]> {
  const out: MazemapRoom[] = [];
  let fromId = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    if (page > 0) await sleep(PAGE_PAUSE_MS);
    const data = await getJson<{ pois?: RawPoi[] }>(`${API}/campus/${campusId}/pois/?fromid=${fromId}&srid=4326`, viewToken);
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

/**
 * Every room a campus shows to the saved link (or to anyone, with no view token), straight from MazeMap
 * (kept in memory for ten minutes; `fresh` skips that). The importer reads the saved copy instead: see
 * lib/mazemap/snapshot.ts.
 */
export async function campusRooms(campusId: number, link: string, options: { fresh?: boolean } = {}): Promise<MazemapRoom[]> {
  const viewToken = await viewTokenFor(link);
  const key = `${campusId}:${viewToken ?? ""}`;
  const hit = roomsCache.get(key);
  if (hit && !options.fresh && Date.now() - hit.at < ROOMS_TTL_MS) return hit.rooms;
  const rooms = loadCampusRooms(campusId, viewToken);
  roomsCache.set(key, { at: Date.now(), rooms });
  rooms.catch(() => roomsCache.delete(key));
  return rooms;
}
