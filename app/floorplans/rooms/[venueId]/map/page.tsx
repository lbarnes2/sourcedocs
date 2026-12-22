"use client";

import { useAccess } from "@/app/components/CurrentUser";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Combine, Hand, Layers, MapPinned, Maximize, MousePointer2, PencilRuler, Plus, Redo2, Save, Trash2, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Callout, Field, Modal, Section, Tabs, Toasts, isDialogOpen } from "@/app/components/ui";
import { useLeaveGuard } from "@/app/components/useLeaveGuard";
import { FloorplanCanvas, type CanvasView, clampZoom } from "@/app/floorplans/FloorplanCanvas";
import { NumericInput } from "@/app/floorplans/NumericInput";
import { MazemapImport, type MazemapImported } from "./MazemapImport";
import { RoomThumb, templateSizeText } from "@/app/floorplans/RoomThumb";
import { objectsPrintBounds, unionBounds } from "@/lib/floorplans/geometry";
import { objectPolygon } from "@/lib/floorplans/measure";
import { polygonArea, roomFromWorldPoints, roomWorldPoints, type Point } from "@/lib/floorplans/room";
import { ROOM_TEMPLATE_UNITS_PER_METRE, templateContentFromPlan } from "@/lib/floorplans/roomTemplates";
import {
  floorObjects,
  placeBeside,
  placementsOf,
  positionsForSave,
  roomsOffMap,
  snapRoomMove,
  snapToWallFaces,
  venueMapSettings,
  type MapPlacements
} from "@/lib/floorplans/venueMap";
import { mazemapIdsOf, roomsWaitingForPlans } from "@/lib/floorplans/mazemapRooms";
import { templateOf } from "@/lib/floorplans/venueRooms";
import { readResponseError } from "@/lib/http/readError";
import type { FloorplanCanvasObject, FloorplanRoomObject, FloorplanRoomTemplate, Venue, VenueFloor } from "@/types";
import type { AppSettings, MazemapSettings } from "@/types/appSettings";

const UPM = ROOM_TEMPLATE_UNITS_PER_METRE;
const GRID = UPM / 2;
const MAX_HISTORY = 100;
const DUPLICATE_NAME_HINT = "Another room in this venue already has this name. That's allowed, but they'll be hard to tell apart.";
const FLOOR_NAMES = ["Ground floor", "First floor", "Second floor", "Third floor", "Fourth floor", "Fifth floor"];

/** Everything the map editor changes, kept together so one undo step covers any of it. */
interface MapState {
  floors: VenueFloor[];
  wallThicknessM: number;
  placements: MapPlacements;
  /** Rooms renamed here, by id, as typed (saved with the map). */
  names: Record<string, string>;
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

function nextFloorName(floors: VenueFloor[]): string {
  const used = new Set(floors.map((f) => f.name.trim().toLowerCase()));
  return FLOOR_NAMES.find((n) => !used.has(n.toLowerCase())) ?? `Floor ${floors.length + 1}`;
}

/** "A", "A and B", "A, B and C". */
const listNames = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? ""));

const metres = (v: number) => Math.round((v / UPM) * 100) / 100;
/** Positions snap to 10 cm when a room is placed or typed in. */
const tidy = (v: number) => Math.round(v / (UPM * 0.1)) * (UPM * 0.1);

/** Arrange a venue's rooms on its floors, so rooms that adjoin line up when they're brought into a plan. */
export default function VenueMapPage() {
  const { canEdit, viewOnly } = useAccess();
  const params = useParams<{ venueId: string }>();
  const venueId = params.venueId;

  const [venue, setVenue] = useState<Venue | null>(null);
  const [loadError, setLoadError] = useState("");
  const [state, setStateRaw] = useState<MapState | null>(null);
  const stateRef = useRef<MapState | null>(null);
  const [floorId, setFloorId] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [view, setView] = useState<CanvasView>({ zoom: 1, pan: { x: 0, y: 0 } });
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [panTool, setPanTool] = useState(false);
  const [roomDraw, setRoomDraw] = useState(false);
  /** A room just drawn on the map, waiting for its name. */
  const [drawn, setDrawn] = useState<{ points: Point[]; name: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const [showBelow, setShowBelow] = useState(true);
  const [snapLabel, setSnapLabel] = useState<string | null>(null);
  const [askDelete, setAskDelete] = useState<VenueFloor | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** The organisation's MazeMap, when one is connected on the Settings page. */
  const [mazemap, setMazemap] = useState<MazemapSettings | null>(null);
  const [importing, setImporting] = useState(false);
  /** Selected rooms being combined into one: which keeps its id (and sign pack), and the name. */
  const [combining, setCombining] = useState<{ roomIds: string[]; keepId: string; name: string } | null>(null);
  const [combineBusy, setCombineBusy] = useState(false);

  const pastRef = useRef<MapState[]>([]);
  const futureRef = useRef<MapState[]>([]);
  const coalesceRef = useRef<{ key: string | null; at: number }>({ key: null, at: 0 });
  const [historySize, setHistorySize] = useState({ undo: 0, redo: 0 });

  const floors = state?.floors ?? [];
  const floorIndex = floors.findIndex((f) => f.id === floorId);
  const floor = floors[floorIndex] ?? null;
  const below = floorIndex > 0 ? floors[floorIndex - 1] : null;

  /** The venue with the map's unsaved renames, for showing. */
  const shownVenue = useMemo(() => {
    if (!venue || !state) return venue;
    const named = Object.entries(state.names).filter(([, n]) => n.trim());
    if (!named.length) return venue;
    const names = new Map(named.map(([id, n]) => [id, n.trim()]));
    return { ...venue, rooms: venue.rooms.map((r) => (names.has(r.id) ? { ...r, name: names.get(r.id)! } : r)) };
  }, [venue, state]);

  /** Another room (not one of `except`) already has this name, as shown on the map. Allowed, but worth a warning. */
  function nameUsedByAnother(name: string, except: string[]): boolean {
    const key = name.trim().toLowerCase();
    return Boolean(key && shownVenue?.rooms.some((r) => !except.includes(r.id) && r.name.trim().toLowerCase() === key));
  }

  const objects = useMemo(
    () => (shownVenue && state && floorId ? floorObjects(shownVenue, state.placements, floorId) : []),
    [shownVenue, state, floorId]
  );
  const objectsRef = useRef<FloorplanCanvasObject[]>([]);
  objectsRef.current = objects;
  const rooms = objects.filter((o): o is FloorplanRoomObject => o.type === "room");
  const validSelected = selectedIds.filter((id) => rooms.some((r) => r.id === id));
  const selectedRooms = rooms.filter((r) => validSelected.includes(r.id));

  const underObjects = useMemo(
    () => (shownVenue && state && below && showBelow ? floorObjects(shownVenue, state.placements, below.id) : []),
    [shownVenue, state, below, showBelow]
  );
  const underRef = useRef<FloorplanCanvasObject[]>([]);
  underRef.current = underObjects;

  /* ---------- history ---------- */

  const setState = useCallback((next: MapState) => {
    stateRef.current = next;
    setStateRaw(next);
  }, []);

  const syncHistory = useCallback(() => setHistorySize({ undo: pastRef.current.length, redo: futureRef.current.length }), []);

  const pushHistory = useCallback(() => {
    if (!stateRef.current) return;
    pastRef.current.push(stateRef.current);
    if (pastRef.current.length > MAX_HISTORY) pastRef.current.shift();
    futureRef.current = [];
    coalesceRef.current = { key: null, at: 0 };
    syncHistory();
  }, [syncHistory]);

  const commit = useCallback(
    (fn: (s: MapState) => MapState, key?: string) => {
      const current = stateRef.current;
      if (!current) return;
      const now = Date.now();
      const same = key && coalesceRef.current.key === key && now - coalesceRef.current.at < 1000;
      if (!same) pushHistory();
      coalesceRef.current = { key: key ?? null, at: now };
      setState(fn(current));
      setDirty(true);
    },
    [pushHistory, setState]
  );

  function undo() {
    const previous = pastRef.current.pop();
    if (!previous || !stateRef.current) return;
    futureRef.current.push(stateRef.current);
    coalesceRef.current = { key: null, at: 0 };
    setState(previous);
    if (!previous.floors.some((f) => f.id === floorId)) setFloorId(previous.floors[0]?.id ?? "");
    setDirty(true);
    syncHistory();
  }

  function redo() {
    const next = futureRef.current.pop();
    if (!next || !stateRef.current) return;
    pastRef.current.push(stateRef.current);
    coalesceRef.current = { key: null, at: 0 };
    setState(next);
    if (!next.floors.some((f) => f.id === floorId)) setFloorId(next.floors[0]?.id ?? "");
    setDirty(true);
    syncHistory();
  }

  const cancelGesture = useCallback(() => {
    const before = pastRef.current.pop();
    if (before) setState(before);
    coalesceRef.current = { key: null, at: 0 };
    syncHistory();
  }, [setState, syncHistory]);

  /* ---------- view ---------- */

  const zoomToFit = useCallback(() => {
    const viewport = viewportRef.current;
    // The floor below counts too, so there's always something to line rooms up with.
    const bounds = unionBounds([objectsPrintBounds(objectsRef.current), objectsPrintBounds(underRef.current)].filter((b) => b != null));
    if (!bounds || !viewport) {
      setView({ zoom: 0.6, pan: { x: 40, y: 40 } });
      return;
    }
    const rect = viewport.getBoundingClientRect();
    const pad = 56;
    const bw = Math.max(1, bounds.maxX - bounds.minX);
    const bh = Math.max(1, bounds.maxY - bounds.minY);
    const zoom = clampZoom(Math.min((rect.width - pad * 2) / bw, (rect.height - pad * 2) / bh));
    setView({ zoom, pan: { x: (rect.width - bw * zoom) / 2 - bounds.minX * zoom, y: (rect.height - bh * zoom) / 2 - bounds.minY * zoom } });
  }, []);

  function viewCentre() {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return { x: 120, y: 120 };
    return { x: (rect.width / 2 - view.pan.x) / view.zoom, y: (rect.height / 2 - view.pan.y) / view.zoom };
  }

  function showFloor(id: string) {
    setFloorId(id);
    setSelectedIds([]);
    requestAnimationFrame(() => zoomToFit());
  }

  /* ---------- load ---------- */

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/venues/${encodeURIComponent(venueId)}`);
        if (!res.ok) throw new Error(await readResponseError(res, "Could not load the venue."));
        const loaded = ((await res.json()) as { venue: Venue }).venue;
        if (cancelled) return;
        const settings = venueMapSettings(loaded);
        const placements = placementsOf(loaded, settings.floors);
        setVenue(loaded);
        setState({ floors: settings.floors, wallThicknessM: settings.wallThicknessM, placements, names: {} });
        // Open on the first floor that has rooms on it.
        const used = settings.floors.find((f) => Object.values(placements).some((p) => p.floorId === f.id));
        setFloorId((used ?? settings.floors[0]).id);
        requestAnimationFrame(() => zoomToFit());
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Could not load the venue.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [venueId, setState, zoomToFit]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await fetch("/api/settings").catch(() => null);
      if (!res?.ok || cancelled) return;
      setMazemap(((await res.json()) as AppSettings).mazemap ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Leaving with unsaved changes asks first.
  useEffect(() => {
    if (!dirty || viewOnly) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty, viewOnly]);

  // The snap readout is for the drag in progress.
  useEffect(() => {
    const clear = () => setSnapLabel(null);
    window.addEventListener("pointerup", clear);
    return () => window.removeEventListener("pointerup", clear);
  }, []);

  /* ---------- editing ---------- */

  function onLive(next: FloorplanCanvasObject[]) {
    const current = stateRef.current;
    if (!current) return;
    const placements = { ...current.placements };
    for (const o of next) {
      if (o.type === "room" && placements[o.id]) placements[o.id] = { floorId, x: o.x, y: o.y };
    }
    setState({ ...current, placements });
    setDirty(true);
  }

  const snapMove = useCallback(
    (moving: FloorplanCanvasObject[], dx: number, dy: number, threshold: number) => {
      const movingRooms = moving.filter((o): o is FloorplanRoomObject => o.type === "room");
      const ids = new Set(movingRooms.map((r) => r.id));
      const others = objectsRef.current.filter((o): o is FloorplanRoomObject => o.type === "room" && !ids.has(o.id));
      const gap = (stateRef.current?.wallThicknessM ?? 0) * UPM;
      const snap = snapRoomMove(movingRooms, others, dx, dy, gap, threshold, (r) => r.name?.trim() || "Room");
      setSnapLabel(snap.label);
      return snap;
    },
    []
  );

  function selectRooms(ids: string[]) {
    // A fixture picked by a selection box stands for its room.
    const owners = ids.map((id) => objectsRef.current.find((o) => o.id === id)?.roomId ?? id);
    setSelectedIds([...new Set(owners)].filter((id) => objectsRef.current.some((o) => o.id === id && o.type === "room")));
  }

  function placeRoom(roomId: string) {
    const template = venue?.rooms.find((r) => r.id === roomId)?.floorplan;
    if (!template || !floor) return;
    const onFloor = objectsRef.current.filter((o): o is FloorplanRoomObject => o.type === "room");
    const at = placeBeside(template.room, onFloor, viewCentre());
    commit((s) => ({ ...s, placements: { ...s.placements, [roomId]: { floorId: floor.id, x: tidy(at.x), y: tidy(at.y) } } }));
    setSelectedIds([roomId]);
    requestAnimationFrame(() => zoomToFit());
  }

  function startRoomDraw() {
    setRoomDraw(true);
    setPanTool(false);
    setSelectedIds([]);
  }

  function onRoomDrawn(points: Point[] | null) {
    setRoomDraw(false);
    if (!points || points.length < 3 || !venue) return;
    const taken = new Set((shownVenue ?? venue).rooms.map((r) => r.name.trim().toLowerCase()));
    let n = venue.rooms.length + 1;
    while (taken.has(`room ${n}`)) n += 1;
    setDrawn({ points, name: `Room ${n}` });
  }

  // Corners of a room being drawn stand the wall thickness off the rooms already on this floor.
  const sketchSnap = useCallback((p: Point, radius: number) => {
    const others = objectsRef.current.filter((o): o is FloorplanRoomObject => o.type === "room");
    return snapToWallFaces(p, others, (stateRef.current?.wallThicknessM ?? 0) * UPM, radius * 1.75, UPM * 0.1);
  }, []);

  /** Add the drawn room to the venue, with its floor plan, and put it on this floor where it was drawn. */
  async function createDrawnRoom() {
    if (!drawn || !venue || !floor) return;
    const name = drawn.name.trim();
    if (!name) return;
    setCreating(true);
    setError("");
    try {
      const shape = { ...roomFromWorldPoints(drawn.points), name };
      const template: FloorplanRoomTemplate = {
        id: crypto.randomUUID(),
        name,
        version: 1,
        updatedAt: new Date().toISOString(),
        ...templateContentFromPlan(shape, [], UPM)
      };
      const res = await fetch(`/api/floorplans/venues/${encodeURIComponent(venue.id)}/rooms`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(template)
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Could not add the room."));
      // The map works on the whole venue: load it again for the new room, keeping the map's unsaved changes.
      const again = await fetch(`/api/venues/${encodeURIComponent(venue.id)}`);
      if (!again.ok) throw new Error(await readResponseError(again, "The room was added, but the venue didn't reload. Refresh the page."));
      setVenue(((await again.json()) as { venue: Venue }).venue);
      // Its place is part of the map, saved (and undone) with the rest of it. Exactly where it was drawn:
      // rounding could pull it off the wall it was drawn against.
      const floorIdNow = floor.id;
      commit((s) => ({ ...s, placements: { ...s.placements, [template.id]: { floorId: floorIdNow, x: shape.x, y: shape.y } } }));
      setSelectedIds([template.id]);
      setDrawn(null);
      setNotice(`Added ${name} to the venue. Save the map to keep it where you drew it, then edit its floor plan to add doors and fixtures.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the room.");
    } finally {
      setCreating(false);
    }
  }

  function renameRoom(id: string, name: string) {
    commit((s) => ({ ...s, names: { ...s.names, [id]: name } }), `room-name:${id}`);
  }

  function takeOff(ids: string[]) {
    if (!ids.length) return;
    commit((s) => {
      const placements = { ...s.placements };
      for (const id of ids) delete placements[id];
      return { ...s, placements };
    });
    setSelectedIds([]);
  }

  function setPosition(roomId: string, axis: "x" | "y", valueM: number) {
    commit(
      (s) => {
        const p = s.placements[roomId];
        return p ? { ...s, placements: { ...s.placements, [roomId]: { ...p, [axis]: valueM * UPM } } } : s;
      },
      `pos:${roomId}:${axis}`
    );
  }

  function nudge(dx: number, dy: number) {
    const ids = new Set(validSelected);
    commit((s) => {
      const placements = { ...s.placements };
      for (const id of ids) {
        const p = placements[id];
        if (p) placements[id] = { ...p, x: p.x + dx, y: p.y + dy };
      }
      return { ...s, placements };
    }, "nudge");
  }

  function addFloor() {
    const added: VenueFloor = { id: crypto.randomUUID(), name: nextFloorName(floors) };
    commit((s) => ({ ...s, floors: [...s.floors, added] }));
    showFloor(added.id);
  }

  function renameFloor(id: string, name: string) {
    commit((s) => ({ ...s, floors: s.floors.map((f) => (f.id === id ? { ...f, name } : f)) }), `floor-name:${id}`);
  }

  function moveFloor(id: string, by: -1 | 1) {
    commit((s) => {
      const list = [...s.floors];
      const i = list.findIndex((f) => f.id === id);
      const j = i + by;
      if (i < 0 || j < 0 || j >= list.length) return s;
      [list[i], list[j]] = [list[j], list[i]];
      return { ...s, floors: list };
    });
  }

  function roomsOn(id: string): number {
    return Object.values(state?.placements ?? {}).filter((p) => p.floorId === id).length;
  }

  function deleteFloor(target: VenueFloor) {
    setAskDelete(null);
    const remaining = floors.filter((f) => f.id !== target.id);
    if (!remaining.length) return;
    commit((s) => ({
      ...s,
      floors: s.floors.filter((f) => f.id !== target.id),
      placements: Object.fromEntries(Object.entries(s.placements).filter(([, p]) => p.floorId !== target.id))
    }));
    if (floorId === target.id) showFloor(remaining[Math.max(0, floors.findIndex((f) => f.id === target.id) - 1)].id);
  }

  /* ---------- save ---------- */

  async function save(): Promise<boolean> {
    if (!venue || !state) return false;
    setSaving(true);
    setError("");
    try {
      const payload = {
        wallThicknessM: state.wallThicknessM,
        floors: state.floors.map((f, i) => ({ id: f.id, name: f.name.trim() || `Floor ${i + 1}` })),
        positions: positionsForSave(venue, state.placements),
        // Renamed rooms; a name left empty keeps the room's old one.
        names: Object.fromEntries(
          Object.entries(state.names)
            .map(([id, n]) => [id, n.trim()] as const)
            .filter(([id, n]) => n && venue.rooms.some((r) => r.id === id && r.name !== n))
        )
      };
      const res = await fetch(`/api/floorplans/venues/${encodeURIComponent(venue.id)}/map`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Could not save the map."));
      const saved = ((await res.json()) as { venue: Venue }).venue;
      // Undo steps from before a rename hold no name for the room, meaning "as saved": give them the old one,
      // so undoing past the save still takes the rename back.
      const before = Object.fromEntries(Object.keys(payload.names).map((id) => [id, venue.rooms.find((r) => r.id === id)!.name]));
      const withOldNames = (s: MapState) => ({ ...s, names: { ...before, ...s.names } });
      pastRef.current = pastRef.current.map(withOldNames);
      futureRef.current = futureRef.current.map(withOldNames);
      setVenue(saved);
      const settings = venueMapSettings(saved);
      setState({ floors: settings.floors, wallThicknessM: settings.wallThicknessM, placements: placementsOf(saved, settings.floors), names: {} });
      setDirty(false);
      setNotice("Map saved.");
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the map.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  useLeaveGuard(dirty, "Save your changes to the map and carry on?", { busy: saving || combineBusy || creating, save });

  /** Rooms came in from MazeMap (already saved): load the venue again and show them. */
  async function afterImport(result: MazemapImported) {
    const res = await fetch(`/api/venues/${encodeURIComponent(venueId)}`);
    if (!res.ok) throw new Error(await readResponseError(res, "The rooms were added, but the venue didn't reload. Refresh the page."));
    const loaded = ((await res.json()) as { venue: Venue }).venue;
    const settings = venueMapSettings(loaded);
    setVenue(loaded);
    setState({ floors: settings.floors, wallThicknessM: settings.wallThicknessM, placements: placementsOf(loaded, settings.floors), names: {} });
    // Undo can't reach back past the import: the rooms are already saved.
    pastRef.current = [];
    futureRef.current = [];
    syncHistory();
    setDirty(false);
    const first = result.added[0];
    if (first) {
      setFloorId(first.floorId);
      setSelectedIds(result.added.filter((a) => a.floorId === first.floorId).map((a) => a.id));
      requestAnimationFrame(() => zoomToFit());
    }
    const n = result.added.length;
    const existing = result.added.filter((a) => a.existing).map((a) => a.name);
    setNotice(
      [
        n ? `Added ${n} room${n === 1 ? "" : "s"} from MazeMap, placed as they are in the building.` : "No new rooms added.",
        existing.length ? `${existing.length > 1 ? `${existing.slice(0, -1).join(", ")} and ${existing[existing.length - 1]}` : existing[0]} went into the room${existing.length === 1 ? "" : "s"} of the same name you already had.` : "",
        result.skipped ? `${result.skipped} ${result.skipped === 1 ? "was" : "were"} already here.` : "",
        result.unusable.length ? `Left out (too small or no proper outline): ${result.unusable.join(", ")}.` : "",
        n ? "Add doors and windows in each room's floor plan." : ""
      ]
        .filter(Boolean)
        .join(" ")
    );
  }

  /** Start combining the selected rooms: the one with a sign pack (or the biggest) stays. */
  function startCombine() {
    if (!venue || selectedRooms.length < 2) return;
    const area = (r: FloorplanRoomObject) => Math.abs(polygonArea(r.points));
    const withSigns = selectedRooms.find((r) => venue.rooms.find((v) => v.id === r.id)?.signage);
    const keep = withSigns ?? [...selectedRooms].sort((a, b) => area(b) - area(a))[0];
    setCombining({ roomIds: selectedRooms.map((r) => r.id), keepId: keep.id, name: keep.name ?? "" });
  }

  async function submitCombine() {
    if (!combining || combineBusy) return;
    setCombineBusy(true);
    setError("");
    try {
      // The rooms are combined where they're saved, so save any moves first.
      if (dirty && !(await save())) return;
      const res = await fetch(`/api/floorplans/venues/${encodeURIComponent(venueId)}/combine`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(combining)
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Couldn't combine the rooms."));
      const result = (await res.json()) as { venue: Venue; roomId: string; droppedOpenings: number; droppedFrom?: string[] };
      const settings = venueMapSettings(result.venue);
      setVenue(result.venue);
      setState({ floors: settings.floors, wallThicknessM: settings.wallThicknessM, placements: placementsOf(result.venue, settings.floors), names: {} });
      // Undo can't reach back past it: it's saved.
      pastRef.current = [];
      futureRef.current = [];
      syncHistory();
      setDirty(false);
      setSelectedIds([result.roomId]);
      const n = combining.roomIds.length;
      setCombining(null);
      setNotice(
        [
          `Combined ${n} rooms into ${combining.name.trim()}.`,
          result.droppedOpenings
            ? `${result.droppedOpenings} door${result.droppedOpenings === 1 ? "" : "s"} or window${result.droppedOpenings === 1 ? "" : "s"} on the walls between them went${
                result.droppedFrom?.length ? ` (from ${listNames(result.droppedFrom)})` : ""
              }.`
            : ""
        ]
          .filter(Boolean)
          .join(" ")
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't combine the rooms.");
    } finally {
      setCombineBusy(false);
    }
  }

  /* ---------- keyboard ---------- */

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  keyHandlerRef.current = (event: KeyboardEvent) => {
    // A dialog's keys are its own: Backspace there mustn't take rooms off the map behind it.
    if (isDialogOpen()) return;
    const meta = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (meta && key === "s") {
      event.preventDefault();
      if (!saving && canEdit) void save();
      return;
    }
    if (isTypingTarget(event.target)) return;
    if (meta && key === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if (meta) return;
    if ((event.key === "Delete" || event.key === "Backspace") && validSelected.length) {
      event.preventDefault();
      takeOff(validSelected);
      return;
    }
    if (event.key === "Escape") {
      if (roomDraw) setRoomDraw(false);
      else setSelectedIds([]);
      return;
    }
    if (event.key.startsWith("Arrow") && validSelected.length) {
      event.preventDefault();
      const step = event.shiftKey ? UPM : UPM * 0.05;
      nudge(event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0, event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0);
      return;
    }
    if (!event.altKey && !event.shiftKey && (key === "v" || key === "h")) {
      setPanTool(key === "h");
      setRoomDraw(false);
      return;
    }
    if (!event.altKey && !event.shiftKey && key === "r" && floor) {
      if (roomDraw) setRoomDraw(false);
      else startRoomDraw();
      return;
    }
    if (event.key === " " && !event.repeat) {
      event.preventDefault();
      setSpaceDown(true);
    }
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => keyHandlerRef.current(e);
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " ") setSpaceDown(false);
    };
    const onBlur = () => setSpaceDown(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  /* ---------- render ---------- */

  if (loadError) {
    return (
      <main className="page">
        <Callout tone="error">{loadError}</Callout>
        <p>
          <Link className="text-link" href={`/venues/${encodeURIComponent(venueId)}`}>
            Back to the venue
          </Link>
        </p>
      </main>
    );
  }

  const inv = 1 / view.zoom;
  const underlay = underObjects.length ? (
    <svg className="fp-underlay" width={1} height={1} aria-hidden="true">
      {underObjects.map((o) => {
        const pts = o.type === "room" ? roomWorldPoints(o) : objectPolygon(o);
        return (
          <path
            key={o.id}
            d={`M ${pts.map((p) => `${p.x} ${p.y}`).join(" L ")} Z`}
            strokeWidth={(o.type === "room" ? 1.5 : 1) * inv}
            strokeDasharray={o.type === "room" ? `${5 * inv} ${4 * inv}` : undefined}
          />
        );
      })}
      {underObjects
        .filter((o): o is FloorplanRoomObject => o.type === "room")
        .map((r) => {
          const pts = roomWorldPoints(r);
          const x = Math.min(...pts.map((p) => p.x));
          const y = Math.max(...pts.map((p) => p.y));
          return (
            <text key={`t-${r.id}`} x={x + 6 * inv} y={y - 6 * inv} fontSize={11 * inv}>
              {r.name}
            </text>
          );
        })}
    </svg>
  ) : null;

  const offMap = shownVenue && state ? roomsOffMap(shownVenue, state.placements) : [];
  const noPlan = venue?.rooms.filter((r) => !r.floorplan) ?? [];
  const single = selectedRooms.length === 1 ? selectedRooms[0] : null;
  const singleTemplate = single ? venue?.rooms.find((r) => r.id === single.id) : undefined;
  const singleNameTaken = Boolean(single && nameUsedByAnother(single.name ?? "", [single.id]));
  const roomHref = (roomId: string) => `/floorplans/rooms/${encodeURIComponent(venueId)}/${encodeURIComponent(roomId)}`;

  return (
    <main className="page page--wide">
      <header className="page-header">
        <div className="page-header-text">
          <p className="field-hint" style={{ margin: 0 }}>
            <Link className="text-link" href="/venues">
              Venues
            </Link>{" "}
            ›{" "}
            <Link className="text-link" href={`/venues/${encodeURIComponent(venueId)}`}>
              {venue?.name ?? "…"}
            </Link>{" "}
            › Map
          </p>
          <h1>Venue map</h1>
        </div>
        <div className="page-header-actions">
          <Link href={`/venues/${encodeURIComponent(venueId)}`} className="btn">
            <ArrowLeft size={15} aria-hidden /> Back
          </Link>
          {mazemap && canEdit ? (
            <button type="button" className="btn" disabled={!state} onClick={() => setImporting(true)}>
              <MapPinned size={15} aria-hidden /> Import from MazeMap
            </button>
          ) : null}
          {canEdit ? (
            <button type="button" className="btn-primary" disabled={saving || !state} onClick={() => void save()} title="Save the map (⌘S)">
              <Save size={15} aria-hidden /> {saving ? "Saving…" : dirty ? "Save map" : "Saved"}
            </button>
          ) : null}
        </div>
      </header>

      <div className="editor">
        <section className="card editor-canvas-card map-canvas-card">
          <div className="toolbar" role="toolbar" aria-label="Map tools">
            {floors.length > 1 ? (
              <Tabs
                value={floorId}
                tabs={floors.map((f) => ({ value: f.id, label: f.name.trim() || "Untitled floor", badge: roomsOn(f.id) || undefined }))}
                onChange={showFloor}
                aria-label="Floors"
              />
            ) : (
              <strong className="map-floor-title">{floor?.name.trim() || "Ground floor"}</strong>
            )}
            <div className="btn-group">
              <button type="button" className="icon-btn" disabled={!historySize.undo} onClick={undo} title="Undo (⌘Z)" aria-label="Undo">
                <Undo2 size={16} />
              </button>
              <button type="button" className="icon-btn" disabled={!historySize.redo} onClick={redo} title="Redo (⇧⌘Z)" aria-label="Redo">
                <Redo2 size={16} />
              </button>
            </div>
            <span className="spacer" />
            <div className="btn-group" role="group" aria-label="Tools">
              <button
                type="button"
                className={`icon-btn${!panTool && !roomDraw ? " icon-btn--on" : ""}`}
                aria-pressed={!panTool && !roomDraw}
                onClick={() => {
                  setPanTool(false);
                  setRoomDraw(false);
                }}
                title="Select and move (V)"
                aria-label="Select tool"
              >
                <MousePointer2 size={16} />
              </button>
              <button
                type="button"
                className={`icon-btn${panTool ? " icon-btn--on" : ""}`}
                aria-pressed={panTool}
                onClick={() => {
                  setPanTool((v) => !v);
                  setRoomDraw(false);
                }}
                title="Hand: drag to pan (H, or hold Space)"
                aria-label="Hand tool"
              >
                <Hand size={16} />
              </button>
              <button
                type="button"
                className={`icon-btn${roomDraw ? " icon-btn--on" : ""}`}
                aria-pressed={roomDraw}
                disabled={!floor}
                onClick={() => (roomDraw ? setRoomDraw(false) : startRoomDraw())}
                title="Draw a new room: click round its walls corner by corner. Corners snap against the walls of rooms already here (R)"
                aria-label="Draw a room"
              >
                <PencilRuler size={16} />
              </button>
              <button
                type="button"
                className={`icon-btn${showBelow && below ? " icon-btn--on" : ""}`}
                aria-pressed={showBelow && Boolean(below)}
                disabled={!below}
                onClick={() => setShowBelow((v) => !v)}
                title={below ? `Show ${below.name.trim() || "the floor below"} faded underneath` : "No floor below this one"}
                aria-label="Show the floor below"
              >
                <Layers size={16} />
              </button>
              <button type="button" className="icon-btn" onClick={zoomToFit} title="Zoom to fit" aria-label="Zoom to fit">
                <Maximize size={16} />
              </button>
            </div>
          </div>
          <FloorplanCanvas
            objects={objects}
            selectedIds={validSelected}
            onSelect={selectRooms}
            gridSize={GRID}
            snapToGrid
            view={view}
            onViewChange={(updater) => setView(updater)}
            viewportRef={viewportRef}
            panActive={panTool || spaceDown}
            frames={[]}
            tableGuests={null}
            colorByOccupancy={false}
            unitsPerMetre={UPM}
            onBeginGesture={pushHistory}
            onCancelGesture={cancelGesture}
            onLive={onLive}
            rigidRooms
            snapMove={snapMove}
            roomDraw={roomDraw}
            onRoomDrawn={onRoomDrawn}
            sketchSnap={sketchSnap}
            underlay={underlay}
            emptyHint={
              !state ? (
                <span>Loading the map…</span>
              ) : (
                <span>
                  Nothing on this floor yet. Place rooms from the “Not on a floor” list, or draw a new one (R). Drag rooms together:
                  walls snap with the wall thickness between them.
                </span>
              )
            }
          />
          {snapLabel ? <div className="map-snap-chip">{snapLabel}</div> : null}
        </section>

        <aside className="editor-side">
          {!state ? null : selectedRooms.length ? (
            <Section
              title={single ? single.name || "Room" : `${selectedRooms.length} rooms`}
              description={single && singleTemplate ? templateSizeText(templateOf(singleTemplate)!) : "Drag to move them together."}
            >
              <div className="stack">
                {single ? (
                  <Field
                    label="Name"
                    hint={
                      singleNameTaken
                        ? DUPLICATE_NAME_HINT
                        : "Saved with the map. It's the room's name everywhere: on the Venues page, its floor plan and signs."
                    }
                  >
                    <input
                      value={state.names[single.id] ?? single.name ?? ""}
                      maxLength={200}
                      aria-label="Room name"
                      onChange={(e) => renameRoom(single.id, e.target.value)}
                      onBlur={(e) => {
                        if (!e.target.value.trim()) renameRoom(single.id, venue?.rooms.find((r) => r.id === single.id)?.name ?? "");
                      }}
                    />
                  </Field>
                ) : null}
                {single ? (
                  <div className="form-grid">
                    <Field label="From the left (m)">
                      <NumericInput key={single.id} value={metres(single.x)} decimals={2} onCommit={(v) => v != null && setPosition(single.id, "x", v)} />
                    </Field>
                    <Field label="From the top (m)">
                      <NumericInput key={single.id} value={metres(single.y)} decimals={2} onCommit={(v) => v != null && setPosition(single.id, "y", v)} />
                    </Field>
                  </div>
                ) : null}
                <p className="field-hint" style={{ margin: 0 }}>
                  Drag to move; walls snap to nearby rooms with {state?.wallThicknessM ?? 0} m between them. Hold Shift to move freely,
                  or use the arrow keys (Shift for 1 m steps).
                </p>
                <div className="map-actions">
                  {single && canEdit ? (
                    <Link className="btn btn-sm" href={roomHref(single.id)}>
                      Edit floor plan
                    </Link>
                  ) : null}
                  {selectedRooms.length > 1 && canEdit ? (
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={startCombine}
                      title="Make one room of these, with one outline: for a space split into parts"
                    >
                      <Combine size={14} aria-hidden /> Combine into one room
                    </button>
                  ) : null}
                  <button type="button" className="btn-sm btn-danger" onClick={() => takeOff(validSelected)}>
                    Take off this floor
                  </button>
                </div>
              </div>
            </Section>
          ) : (
            <>
              <Section
                title="Floors"
                description="Rooms line up with rooms on the same floor. The top floor is at the top."
                actions={
                  <button type="button" className="btn-sm" onClick={addFloor} disabled={!state}>
                    <Plus size={14} aria-hidden /> Add floor
                  </button>
                }
              >
                <ul className="map-floor-list">
                  {[...floors].reverse().map((f) => {
                    const i = floors.indexOf(f);
                    const n = roomsOn(f.id);
                    return (
                      <li key={f.id} className={f.id === floorId ? "map-floor map-floor--on" : "map-floor"}>
                        <input
                          value={f.name}
                          maxLength={100}
                          aria-label="Floor name"
                          placeholder="Floor name"
                          onFocus={() => f.id !== floorId && showFloor(f.id)}
                          onChange={(e) => renameFloor(f.id, e.target.value)}
                        />
                        <span className="field-hint map-floor-count">{n ? `${n} room${n === 1 ? "" : "s"}` : "Empty"}</span>
                        <button type="button" className="icon-btn icon-btn--sm" title="Move up a floor" aria-label={`Move ${f.name} up`} disabled={i === floors.length - 1} onClick={() => moveFloor(f.id, 1)}>
                          <ArrowUp size={14} />
                        </button>
                        <button type="button" className="icon-btn icon-btn--sm" title="Move down a floor" aria-label={`Move ${f.name} down`} disabled={i === 0} onClick={() => moveFloor(f.id, -1)}>
                          <ArrowDown size={14} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn--sm btn-danger"
                          title={floors.length > 1 ? "Remove floor" : "A venue map needs at least one floor"}
                          aria-label={`Remove ${f.name}`}
                          disabled={floors.length < 2}
                          onClick={() => (n ? setAskDelete(f) : deleteFloor(f))}
                        >
                          <Trash2 size={14} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <Field label="Wall thickness (m)" hint="Left between facing walls when rooms snap together. Room plans are drawn to their inside walls.">
                  <NumericInput
                    value={state?.wallThicknessM ?? 0.3}
                    min={0}
                    max={2}
                    decimals={2}
                    onCommit={(v) => v != null && commit((s) => ({ ...s, wallThicknessM: v }), "wall")}
                  />
                </Field>
              </Section>

              <Section title={`Rooms on ${floor?.name.trim() || "this floor"}`}>
                {rooms.length ? (
                  <ul className="map-room-list">
                    {rooms.map((r) => (
                      <li key={r.id}>
                        <button type="button" className="map-room" onClick={() => setSelectedIds([r.id])}>
                          {r.name || "Room"}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="field-hint" style={{ margin: 0 }}>
                    None yet.
                  </p>
                )}
              </Section>

              <Section title="Not on a floor" description={offMap.length ? "Place a room, then drag it into position." : undefined}>
                {offMap.length ? (
                  <ul className="map-room-list">
                    {offMap.map((r) => (
                      <li key={r.id} className="map-room-off">
                        <RoomThumb room={r.floorplan!.room} fixtures={r.floorplan!.fixtures} size={40} />
                        <span className="map-room-name">{r.name}</span>
                        <button type="button" className="btn-sm" onClick={() => placeRoom(r.id)} disabled={!floor}>
                          Place
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="field-hint" style={{ margin: 0 }}>
                    Every room with a floor plan is on a floor.
                  </p>
                )}
                {noPlan.length ? (
                  <p className="field-hint" style={{ margin: "10px 0 0" }}>
                    No floor plan yet, so not on the map:{" "}
                    {noPlan.map((r, i) => (
                      <span key={r.id}>
                        {i ? ", " : ""}
                        <Link className="text-link" href={roomHref(r.id)}>
                          {r.name}
                        </Link>
                      </span>
                    ))}
                    .
                  </p>
                ) : null}
              </Section>
            </>
          )}
        </aside>
      </div>

      {drawn ? (
        <Modal
          title="Add the room to the venue"
          onClose={() => !creating && setDrawn(null)}
          size="sm"
          footer={
            <>
              <span className="spacer" />
              <button type="button" disabled={creating} onClick={() => setDrawn(null)}>
                Cancel
              </button>
              <button type="button" className="btn-primary" disabled={creating || !drawn.name.trim()} onClick={() => void createDrawnRoom()}>
                {creating ? "Adding…" : "Add room"}
              </button>
            </>
          }
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void createDrawnRoom();
            }}
          >
            <Field
              label="Room name"
              hint={nameUsedByAnother(drawn.name, []) ? DUPLICATE_NAME_HINT : `It goes on ${floor?.name.trim() || "this floor"} where you drew it. Add doors and fixtures in its floor plan.`}
            >
              <input autoFocus value={drawn.name} maxLength={200} onChange={(e) => setDrawn({ ...drawn, name: e.target.value })} />
            </Field>
          </form>
        </Modal>
      ) : null}

      {importing && mazemap && venue ? (
        <MazemapImport
          venueId={venueId}
          mazemap={mazemap}
          have={new Set(venue.rooms.flatMap(mazemapIdsOf))}
          waiting={new Set(roomsWaitingForPlans(venue).keys())}
          roomCount={venue.rooms.length}
          dirty={dirty}
          beforeImport={async () => (dirty ? save() : true)}
          onClose={() => setImporting(false)}
          onImported={afterImport}
        />
      ) : null}

      {combining && shownVenue ? (() => {
        // Names as shown on the map, renames not yet saved included.
        const parts = combining.roomIds.map((id) => shownVenue.rooms.find((r) => r.id === id)).filter((r): r is NonNullable<typeof r> => Boolean(r));
        const signs = parts.filter((r) => r.signage);
        const others = parts.filter((r) => r.id !== combining.keepId);
        const nameTaken = nameUsedByAnother(combining.name, combining.roomIds);
        const blocked = signs.length > 1 || !combining.name.trim();
        return (
          <Modal
            title={`Combine ${parts.length} rooms into one`}
            onClose={() => !combineBusy && setCombining(null)}
            size="sm"
            footer={
              <>
                <span className="spacer" />
                <button type="button" disabled={combineBusy} onClick={() => setCombining(null)}>
                  Cancel
                </button>
                <button type="button" className="btn-primary" disabled={combineBusy || blocked} onClick={() => void submitCombine()}>
                  {combineBusy ? "Combining…" : "Combine rooms"}
                </button>
              </>
            }
          >
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                if (!blocked) void submitCombine();
              }}
            >
              <p style={{ margin: 0 }}>
                One room with one outline, where they are now. Walls between them go, with any doors or windows on those walls; fixtures
                stay where they are.
              </p>
              <Field label="Name" hint={nameTaken ? DUPLICATE_NAME_HINT : undefined}>
                <input autoFocus value={combining.name} maxLength={200} onChange={(e) => setCombining({ ...combining, name: e.target.value })} />
              </Field>
              <Field
                label="Keep"
                hint="The room that stays, with its sign pack and anything else linked to it. The others' notes and details move to it."
              >
                <select value={combining.keepId} onChange={(e) => setCombining({ ...combining, keepId: e.target.value })}>
                  {parts.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                      {r.signage ? " · sign pack" : ""}
                    </option>
                  ))}
                </select>
              </Field>
              {signs.length > 1 ? (
                <Callout tone="warning">
                  {signs.map((r) => r.name).join(" and ")} each have a sign pack. A room can only have one: merge or remove the others on the
                  Venues page first.
                </Callout>
              ) : (
                <p className="field-hint" style={{ margin: 0 }}>
                  {others.map((r) => r.name).join(", ")} {others.length === 1 ? "is" : "are"} removed from the venue. Floor plans already made
                  from {others.length === 1 ? "it" : "them"} keep their layout, but won&apos;t follow changes to this room.
                </p>
              )}
            </form>
          </Modal>
        );
      })() : null}

      {askDelete ? (
        <Modal
          title={`Remove ${askDelete.name.trim() || "this floor"}?`}
          onClose={() => setAskDelete(null)}
          size="sm"
          footer={
            <>
              <span className="spacer" />
              <button type="button" onClick={() => setAskDelete(null)}>
                Cancel
              </button>
              <button type="button" className="btn-danger" onClick={() => deleteFloor(askDelete)}>
                Remove floor
              </button>
            </>
          }
        >
          <p style={{ margin: 0 }}>
            Its {roomsOn(askDelete.id)} room{roomsOn(askDelete.id) === 1 ? "" : "s"} go back to “Not on a floor”. Their floor plans aren&apos;t
            changed, and you can undo this.
          </p>
        </Modal>
      ) : null}

      <Toasts>
        {error ? (
          <Callout tone="error" onDismiss={() => setError("")}>
            {error}
          </Callout>
        ) : null}
        {notice ? (
          <Callout tone="info" onDismiss={() => setNotice("")}>
            {notice}
          </Callout>
        ) : null}
      </Toasts>
    </main>
  );
}
