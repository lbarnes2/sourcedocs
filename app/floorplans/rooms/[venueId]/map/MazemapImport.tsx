"use client";

import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Callout, Field, Modal, Tabs } from "@/app/components/ui";
import { MAX_VENUE_ROOMS, MIN_ROOM_AREA_M2 } from "@/lib/floorplans/mazemapRooms";
import { readResponseError } from "@/lib/http/readError";
import type { MazemapBuildingChoice, MazemapBuildingSummary, MazemapRoomChoice, MazemapSettings } from "@/types/appSettings";

const CAMPUS_KEY = "floorplans.mazemapCampus";

export interface MazemapImported {
  added: Array<{ id: string; name: string; floorId: string; existing?: boolean }>;
  skipped: number;
  unusable: string[];
}

/** "today", "yesterday", "3 days ago", or the date. */
function copiedWhen(iso: string): string {
  const then = new Date(iso);
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return `today at ${then.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return `on ${then.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
}

function centroid(points: Array<[number, number]>): [number, number] {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    const f = x0 * y1 - x1 * y0;
    a += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  if (Math.abs(a) < 1e-9) return points[0];
  return [cx / (3 * a), cy / (3 * a)];
}

/** One floor of a building, drawn small: click a room to pick it. */
function FloorPreview({
  rooms,
  picked,
  have,
  onToggle
}: {
  rooms: MazemapRoomChoice[];
  picked: Set<number>;
  have: Set<number>;
  onToggle: (id: number) => void;
}) {
  const all = rooms.flatMap((r) => r.points);
  if (!all.length) return null;
  const minX = Math.min(...all.map((p) => p[0]));
  const minY = Math.min(...all.map((p) => p[1]));
  const maxX = Math.max(...all.map((p) => p[0]));
  const maxY = Math.max(...all.map((p) => p[1]));
  const pad = Math.max(maxX - minX, maxY - minY) * 0.03 + 1;
  const w = maxX - minX + pad * 2;
  const h = maxY - minY + pad * 2;
  // Labels about 1.2% of the drawing's width, so they stay legible whatever the building's size.
  const font = Math.max(w, h) * 0.014;
  return (
    <svg className="mm-preview" viewBox={`${minX - pad} ${minY - pad} ${w} ${h}`} role="group" aria-label="Rooms on this floor">
      {rooms.map((r) => {
        const state = have.has(r.poiId) ? "have" : r.area < MIN_ROOM_AREA_M2 ? "small" : picked.has(r.poiId) ? "on" : "off";
        const [cx, cy] = centroid(r.points);
        return (
          <g
            key={r.poiId}
            className={`mm-room mm-room--${state}${r.kind !== "room" ? " mm-room--open" : ""}`}
            onClick={() => (state === "on" || state === "off") && onToggle(r.poiId)}
          >
            <title>{`${r.name}${state === "have" ? " (already in this venue)" : state === "small" ? " (too small to plan)" : ""}`}</title>
            <polygon points={r.points.map((p) => p.join(",")).join(" ")} />
            {r.area > 12 ? (
              <text x={cx} y={cy} fontSize={font} textAnchor="middle" dominantBaseline="middle">
                {r.name}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

/**
 * Pick rooms from the connected MazeMap to add to a venue: campus, building, then rooms by floor. Rooms
 * come in with their outlines, placed on the venue map where they are in the building.
 */
export function MazemapImport({
  venueId,
  mazemap,
  have,
  waiting,
  roomCount,
  dirty,
  beforeImport,
  onClose,
  onImported
}: {
  venueId: string;
  mazemap: MazemapSettings;
  /** MazeMap rooms the venue already has. */
  have: Set<number>;
  /** Names (lower case) of the venue's rooms with no floor plan yet: a MazeMap room with one of these goes into that room. */
  waiting: Set<string>;
  /** Rooms the venue has now (a venue can have up to MAX_VENUE_ROOMS). */
  roomCount: number;
  /** The map has unsaved changes: they're saved first. */
  dirty: boolean;
  /** Save the map's changes, so the import builds on them; false when that failed. */
  beforeImport: () => Promise<boolean>;
  onClose: () => void;
  /** Called once the rooms are in, before the dialog closes; throwing keeps it open. */
  onImported: (result: MazemapImported) => Promise<void>;
}) {
  const [campusId, setCampusId] = useState<number>(() => {
    const stored = typeof window !== "undefined" ? Number(window.localStorage.getItem(CAMPUS_KEY)) : NaN;
    return mazemap.campuses.some((c) => c.id === stored) ? stored : mazemap.campuses[0].id;
  });
  const [buildings, setBuildings] = useState<MazemapBuildingSummary[] | null>(null);
  const [buildingId, setBuildingId] = useState<number | null>(null);
  const [building, setBuilding] = useState<MazemapBuildingChoice | null>(null);
  const [loadingBuilding, setLoadingBuilding] = useState(false);
  const [filter, setFilter] = useState("");
  const [floorLabel, setFloorLabel] = useState("");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  /** When the saved copy of the campus was fetched from MazeMap. */
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  /** Counts building requests, so an answer for a building that's no longer picked is ignored. */
  const buildingRequest = useRef(0);

  useEffect(() => {
    let cancelled = false;
    buildingRequest.current += 1;
    setLoadingBuilding(false);
    setBuildings(null);
    setBuildingId(null);
    setBuilding(null);
    setPicked(new Set());
    setFetchedAt(null);
    setLoading(true);
    setError("");
    window.localStorage.setItem(CAMPUS_KEY, String(campusId));
    void (async () => {
      try {
        const res = await fetch(`/api/mazemap/rooms?campusId=${campusId}`);
        if (!res.ok) throw new Error(await readResponseError(res, "Couldn't load rooms from MazeMap."));
        const data = (await res.json()) as { buildings: MazemapBuildingSummary[]; fetchedAt: string };
        if (!cancelled) {
          setBuildings(data.buildings);
          setFetchedAt(data.fetchedAt);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Couldn't load rooms from MazeMap.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [campusId]);

  const floor = building?.floors.find((f) => f.label === floorLabel) ?? building?.floors[0] ?? null;
  const shownRooms = floor ? floor.rooms.filter((r) => !filter.trim() || r.name.toLowerCase().includes(filter.trim().toLowerCase())) : [];

  /** Fetch the campus from MazeMap again, then show the building that was open (picks on it are kept). */
  async function refresh() {
    setRefreshing(true);
    setError("");
    try {
      const res = await fetch(`/api/mazemap/rooms?campusId=${campusId}&refresh=1`);
      if (!res.ok) throw new Error(await readResponseError(res, "Couldn't refresh the rooms from MazeMap."));
      const data = (await res.json()) as { buildings: MazemapBuildingSummary[]; fetchedAt: string };
      setBuildings(data.buildings);
      setFetchedAt(data.fetchedAt);
      if (buildingId != null) {
        if (data.buildings.some((b) => b.id === buildingId)) await chooseBuilding(buildingId, { keepPicks: true });
        else {
          setBuildingId(null);
          setBuilding(null);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't refresh the rooms from MazeMap.");
    } finally {
      setRefreshing(false);
    }
  }

  async function chooseBuilding(id: number, options: { keepPicks?: boolean } = {}) {
    const request = ++buildingRequest.current;
    const current = () => request === buildingRequest.current;
    setBuildingId(id);
    if (!options.keepPicks) {
      setBuilding(null);
      setPicked(new Set());
      setFilter("");
    }
    setLoadingBuilding(true);
    setError("");
    try {
      const res = await fetch(`/api/mazemap/rooms?campusId=${campusId}&buildingId=${id}`);
      if (!res.ok) throw new Error(await readResponseError(res, "Couldn't load the building from MazeMap."));
      const next = ((await res.json()) as { building: MazemapBuildingChoice }).building;
      if (!current()) return;
      setBuilding(next);
      if (!options.keepPicks || !next.floors.some((f) => f.label === floorLabel)) setFloorLabel(next.floors[0]?.label ?? "");
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : "Couldn't load the building from MazeMap.");
    } finally {
      if (current()) setLoadingBuilding(false);
    }
  }

  /** Rooms already in the venue, and cupboards too small to plan, can't be picked. */
  const pickable = (r: MazemapRoomChoice) => !have.has(r.poiId) && r.area >= MIN_ROOM_AREA_M2;

  function toggle(id: number) {
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function setFloor(on: boolean) {
    if (!floor) return;
    setPicked((s) => {
      const next = new Set(s);
      for (const r of shownRooms) {
        if (!pickable(r)) continue;
        if (on) next.add(r.poiId);
        else next.delete(r.poiId);
      }
      return next;
    });
  }

  const pickedHere = useMemo(() => {
    const ids = new Set(building?.floors.flatMap((f) => f.rooms.map((r) => r.poiId)) ?? []);
    return [...picked].filter((id) => ids.has(id));
  }, [picked, building]);

  async function runImport() {
    if (!pickedHere.length) return;
    setImporting(true);
    setError("");
    try {
      if (!(await beforeImport())) throw new Error("Couldn't save your map changes, so nothing was added. Try saving the map first.");
      const res = await fetch(`/api/floorplans/venues/${encodeURIComponent(venueId)}/mazemap-import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campusId, buildingId, poiIds: pickedHere })
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Couldn't add the rooms."));
      await onImported((await res.json()) as MazemapImported);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't add the rooms.");
      setImporting(false);
    }
  }

  const label = `Add ${pickedHere.length} room${pickedHere.length === 1 ? "" : "s"}`;
  const space = Math.max(0, MAX_VENUE_ROOMS - roomCount);
  const tooMany = pickedHere.length > space;

  return (
    <Modal
      title="Import rooms from MazeMap"
      size="xl"
      // Rooms being added are added whatever happens here: the dialog stays until they're in.
      onClose={() => !importing && onClose()}
      footer={
        <>
          <span className={`field-hint mm-foot-hint${tooMany ? " mm-foot-hint--warn" : ""}`}>
            {tooMany
              ? `A venue can have up to ${MAX_VENUE_ROOMS} rooms, so this one has room for ${space} more. Pick fewer.`
              : `${dirty ? "Your map changes are saved first. " : ""}Rooms come in placed as they are in the building, without doors or windows.`}
          </span>
          <button type="button" className="btn" onClick={onClose} disabled={importing}>
            Cancel
          </button>
          <button type="button" className="btn-primary" disabled={importing || !pickedHere.length || tooMany} onClick={() => void runImport()}>
            {importing ? "Adding…" : label}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="form-grid">
          {mazemap.campuses.length > 1 ? (
            <Field label="Campus">
              <select value={campusId} onChange={(e) => setCampusId(Number(e.target.value))} disabled={importing || refreshing}>
                {mazemap.campuses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <Field label="Building">
            <select
              value={buildingId ?? ""}
              onChange={(e) => void chooseBuilding(Number(e.target.value))}
              disabled={!buildings?.length || importing || refreshing}
              autoFocus
            >
              <option value="" disabled>
                {loading ? "Loading rooms…" : buildings?.length ? "Pick a building" : "No rooms shared on this campus"}
              </option>
              {buildings?.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.rooms} room{b.rooms === 1 ? "" : "s"})
                </option>
              ))}
            </select>
          </Field>
        </div>

        {loading || refreshing ? (
          <p className="field-hint" style={{ margin: 0 }}>
            {refreshing ? "Fetching this campus from MazeMap again" : "Loading rooms"}… If it hasn&apos;t been fetched before this can take
            half a minute: MazeMap is asked a page at a time. After that it&apos;s saved, and opens straight away.
          </p>
        ) : fetchedAt ? (
          <p className="field-hint mm-copied" style={{ margin: 0 }}>
            <span>
              From MazeMap, saved {copiedWhen(fetchedAt)}. Rooms changed on MazeMap since then show up when you refresh.
            </span>
            <button type="button" className="btn-sm btn-ghost" onClick={() => void refresh()} disabled={importing}>
              <RefreshCw size={14} aria-hidden /> Refresh from MazeMap
            </button>
          </p>
        ) : null}

        {error ? (
          <Callout tone="error" onDismiss={() => setError("")}>
            {error}
          </Callout>
        ) : null}

        {buildings && !buildings.length && !loading ? (
          <p className="field-hint" style={{ margin: 0 }}>
            Your MazeMap link doesn&apos;t show any room outlines on this campus.
          </p>
        ) : null}

        {loadingBuilding && !refreshing ? <p className="field-hint" style={{ margin: 0 }}>Loading the building…</p> : null}

        {building && floor ? (
          <>
            {building.floors.length > 1 ? (
              <Tabs
                value={floor.label}
                tabs={building.floors.map((f) => ({
                  value: f.label,
                  label: f.label,
                  badge: f.rooms.filter((r) => picked.has(r.poiId)).length || undefined
                }))}
                onChange={(label) => {
                  setFloorLabel(label);
                  setFilter("");
                }}
                aria-label="Floors"
              />
            ) : null}
            <div className="mm-pick">
              <FloorPreview rooms={floor.rooms} picked={picked} have={have} onToggle={toggle} />
              <div className="mm-list">
                <div className="row">
                  <input
                    className="mm-filter"
                    type="search"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder={`Find on ${floor.label.toLowerCase()}`}
                    aria-label="Find a room"
                  />
                  <button type="button" className="btn-sm" onClick={() => setFloor(true)}>
                    All
                  </button>
                  <button type="button" className="btn-sm" onClick={() => setFloor(false)}>
                    None
                  </button>
                </div>
                <ul>
                  {shownRooms.map((r) => {
                    const already = have.has(r.poiId);
                    const small = !already && r.area < MIN_ROOM_AREA_M2;
                    const joins = !already && !small && waiting.has(r.name.trim().toLowerCase());
                    return (
                      <li key={r.poiId}>
                        <label className="check-row">
                          <input type="checkbox" checked={already || picked.has(r.poiId)} disabled={already || small} onChange={() => toggle(r.poiId)} />
                          <span className="mm-name">{r.name}</span>
                          <span className="field-hint">
                            {already
                              ? "Already added"
                              : small
                                ? "Too small to plan"
                                : [joins ? "Into your room of this name" : null, r.kind === "room" ? null : "Open area", `${Math.round(r.area)} m²`, r.capacity ? `${r.capacity} people` : null]
                                  .filter(Boolean)
                                  .join(" · ")}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
            <p className="field-hint" style={{ margin: 0 }}>
              Click rooms on the drawing or tick them in the list. All and None apply to the rooms listed.
            </p>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
