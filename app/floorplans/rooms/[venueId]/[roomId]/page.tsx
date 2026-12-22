"use client";

import { useAccess } from "@/app/components/CurrentUser";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Hand, ImagePlus, Maximize, MousePointer2, PencilRuler, Redo2, RulerDimensionLine, Save, Shapes, Square, Type, Undo2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Callout, Dropzone, Field, Section, Switch, Toasts } from "@/app/components/ui";
import { useLeaveGuard } from "@/app/components/useLeaveGuard";
import { FloorplanCanvas, type CanvasView, clampZoom } from "@/app/floorplans/FloorplanCanvas";
import { Inspector } from "@/app/floorplans/Inspector";
import { MenuButton, MenuItem, MenuSeparator } from "@/app/floorplans/Menu";
import { allPresets } from "@/app/floorplans/presets";
import { useFloorplanLibrary } from "@/app/floorplans/useFloorplanLibrary";
import { furnitureSizeText } from "@/lib/floorplans/furniture";
import { objectsPrintBounds, type Point } from "@/lib/floorplans/geometry";
import { movingObjects } from "@/lib/floorplans/moveTogether";
import { polygonArea, roomFromWorldPoints, roomLocalBounds, snapAngle } from "@/lib/floorplans/room";
import { ROOM_TEMPLATE_UNITS_PER_METRE, isFixtureType, roomNamesOf, templateContentFromPlan } from "@/lib/floorplans/roomTemplates";
import { parseMetres, prepareTraceImage, traceImageUrl } from "@/lib/floorplans/traceImageFile";
import { readResponseError } from "@/lib/http/readError";
import { floorplanVenueOf, templateOf } from "@/lib/floorplans/venueRooms";
import type { FloorplanCanvasObject, FloorplanRoomObject, FloorplanRoomTemplate, FloorplanVenue, RoomTrace, Venue } from "@/types";

const UPM = ROOM_TEMPLATE_UNITS_PER_METRE;
const GRID = UPM / 2;
/** Built-in fixtures; furniture from the library (Settings) is listed after them. Tables stay with the plan. */
const FIXTURE_PRESET_IDS = ["entrance", "keep-clear"];
const MAX_HISTORY = 100;
const TRACE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,application/pdf,.pdf";

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

/** The room and its fixtures as objects on the editor canvas (templates are already at the editor's scale). */
function objectsOf(template: FloorplanRoomTemplate): FloorplanCanvasObject[] {
  // Labelled with the room's name (the floor plan's own copy can be out of date in older data).
  return [{ ...template.room, name: template.name }, ...template.fixtures.map((f) => ({ ...f, roomId: template.room.id }))];
}

/** Edit one room template: its walls, doors and windows, and the fixtures that stay with the room. */
export default function RoomTemplateEditorPage() {
  const { canEdit, viewOnly } = useAccess();
  const params = useParams<{ venueId: string; roomId: string }>();
  const router = useRouter();
  const library = useFloorplanLibrary();
  const { furniture } = library;
  const presets = useMemo(() => allPresets(library), [library]);
  const venueId = params.venueId;
  /** "new" adds a room; a room on the Venues page that has no floor plan yet also starts empty. */
  const [isNew, setIsNew] = useState(params.roomId === "new");

  const [venue, setVenue] = useState<FloorplanVenue | null>(null);
  /** Doors can lead to the venue's other rooms, named on the door when printed on their own. */
  const roomNames = useMemo(() => (venue ? roomNamesOf([venue]) : {}), [venue]);
  const doorways = useMemo(
    () => ({ rooms: (venue?.allRooms ?? []).filter((r) => r.id !== params.roomId), opensInto: {} }),
    [venue, params.roomId]
  );
  const [loadError, setLoadError] = useState("");
  const [template, setTemplate] = useState<FloorplanRoomTemplate | null>(null);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [objects, setObjectsState] = useState<FloorplanCanvasObject[]>([]);
  const objectsRef = useRef<FloorplanCanvasObject[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [openingIdRaw, setOpeningId] = useState<string | null>(null);
  const [view, setView] = useState<CanvasView>({ zoom: 1, pan: { x: 0, y: 0 } });
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [roomDraw, setRoomDraw] = useState(false);
  const [panTool, setPanTool] = useState(false);
  const [measureMode, setMeasureMode] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  /** The image to trace over. Its x/y here are places on the canvas; it's saved relative to the room. */
  const [trace, setTraceState] = useState<RoomTrace | null>(null);
  const traceRef = useRef<RoomTrace | null>(null);
  const setTrace = useCallback((next: RoomTrace | null) => {
    traceRef.current = next;
    setTraceState(next);
  }, []);
  const [traceBusy, setTraceBusy] = useState(false);
  const traceFileRef = useRef<HTMLInputElement | null>(null);
  /** Setting the image's scale: the two points picked so far, and where the second would go. */
  const [scaling, setScaling] = useState<{ a: Point | null; b: Point | null; hover: Point | null } | null>(null);
  const [scaleLength, setScaleLength] = useState("");
  const scaleInputRef = useRef<HTMLInputElement | null>(null);

  const pastRef = useRef<FloorplanCanvasObject[][]>([]);
  const futureRef = useRef<FloorplanCanvasObject[][]>([]);
  const coalesceRef = useRef<{ key: string | null; at: number }>({ key: null, at: 0 });
  const [historySize, setHistorySize] = useState({ undo: 0, redo: 0 });

  const room = objects.find((o): o is FloorplanRoomObject => o.type === "room") ?? null;
  const roomCount = objects.filter((o) => o.type === "room").length;
  const validSelected = selectedIds.filter((id) => objects.some((o) => o.id === id));
  const primary = objects.find((o) => o.id === validSelected[validSelected.length - 1]) ?? null;
  const openingId =
    primary?.type === "room" && validSelected.length === 1 && primary.openings?.some((o) => o.id === openingIdRaw) ? openingIdRaw : null;

  /* ---------- history ---------- */

  const setObjects = useCallback((next: FloorplanCanvasObject[]) => {
    objectsRef.current = next;
    setObjectsState(next);
  }, []);

  const syncHistory = useCallback(() => setHistorySize({ undo: pastRef.current.length, redo: futureRef.current.length }), []);

  const pushHistory = useCallback(() => {
    pastRef.current.push(objectsRef.current);
    if (pastRef.current.length > MAX_HISTORY) pastRef.current.shift();
    futureRef.current = [];
    coalesceRef.current = { key: null, at: 0 };
    syncHistory();
  }, [syncHistory]);

  const commitObjects = useCallback(
    (fn: (list: FloorplanCanvasObject[]) => FloorplanCanvasObject[], key?: string) => {
      const now = Date.now();
      const same = key && coalesceRef.current.key === key && now - coalesceRef.current.at < 1000;
      if (!same) pushHistory();
      coalesceRef.current = { key: key ?? null, at: now };
      setObjects(fn(objectsRef.current));
      setDirty(true);
    },
    [pushHistory, setObjects]
  );

  function undo() {
    const previous = pastRef.current.pop();
    if (!previous) return;
    futureRef.current.push(objectsRef.current);
    coalesceRef.current = { key: null, at: 0 };
    setObjects(previous);
    setDirty(true);
    syncHistory();
  }

  function redo() {
    const next = futureRef.current.pop();
    if (!next) return;
    pastRef.current.push(objectsRef.current);
    coalesceRef.current = { key: null, at: 0 };
    setObjects(next);
    setDirty(true);
    syncHistory();
  }

  const cancelGesture = useCallback(() => {
    const before = pastRef.current.pop();
    if (before) setObjects(before);
    coalesceRef.current = { key: null, at: 0 };
    syncHistory();
  }, [setObjects, syncHistory]);

  /* ---------- view ---------- */

  const zoomToFit = useCallback(() => {
    const viewport = viewportRef.current;
    // The room once it's drawn (an image to trace over may show a whole floor); the image until then.
    const t = traceRef.current;
    const bounds =
      objectsPrintBounds(objectsRef.current) ??
      (t && !t.hidden ? { minX: t.x, minY: t.y, maxX: t.x + t.width, maxY: t.y + t.height } : null);
    if (!bounds || !viewport) {
      setView({ zoom: 1, pan: { x: 40, y: 40 } });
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

  /* ---------- load ---------- */

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/venues/${encodeURIComponent(venueId)}`);
        if (!res.ok) throw new Error(await readResponseError(res, "Could not load the venue."));
        const shared = ((await res.json()) as { venue: Venue }).venue;
        if (cancelled) return;
        setVenue(floorplanVenueOf(shared));
        if (params.roomId === "new") {
          setName("");
          setObjects([]);
        } else {
          const room = shared.rooms.find((r) => r.id === params.roomId);
          if (!room) throw new Error("That room isn't in this venue any more.");
          const t = templateOf(room);
          setTemplate(t);
          setIsNew(!t);
          setName(room.name);
          setNotes(room.notes ?? "");
          setObjects(t ? objectsOf(t) : []);
          setTrace(t?.trace ? { ...t.trace, x: t.room.x + t.trace.x, y: t.room.y + t.trace.y } : null);
        }
        requestAnimationFrame(() => zoomToFit());
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Could not load the room.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [venueId, params.roomId, setObjects, setTrace, zoomToFit]);

  // Leaving with unsaved changes asks first.
  useEffect(() => {
    if (!dirty || viewOnly) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty, viewOnly]);

  /* ---------- editing ---------- */

  function startRoomDraw() {
    if (room) return;
    setScaling(null);
    setRoomDraw(true);
    setPanTool(false);
    setMeasureMode(false);
    setSelectedIds([]);
  }

  function onRoomDrawn(points: { x: number; y: number }[] | null) {
    setRoomDraw(false);
    if (!points || points.length < 3) return;
    const drawn = { ...roomFromWorldPoints(points), name: name.trim() || undefined };
    commitObjects((list) => [drawn, ...list.map((o) => ({ ...o, roomId: drawn.id }))]);
    setSelectedIds([drawn.id]);
    requestAnimationFrame(() => zoomToFit());
  }

  function addPreset(presetId: string) {
    const preset = presets.find((p) => p.id === presetId);
    if (!preset) return;
    const c = viewCentre();
    const centre = { x: Math.round(c.x / GRID) * GRID, y: Math.round(c.y / GRID) * GRID };
    let obj = preset.build(centre, objectsRef.current, UPM);
    if (obj.type === "room") {
      if (room) return;
      obj = { ...obj, name: name.trim() || undefined };
    } else if (room) {
      obj = { ...obj, roomId: room.id };
    }
    const placed = obj;
    commitObjects((list) =>
      placed.type === "room" ? [placed, ...list.map((o) => ({ ...o, roomId: placed.id }))] : preset.behind ? [placed, ...list] : [...list, placed]
    );
    setSelectedIds([placed.id]);
    if (placed.type === "room") requestAnimationFrame(() => zoomToFit());
  }

  function deleteSelection() {
    if (!validSelected.length) return;
    const gone = new Set(validSelected);
    commitObjects((list) => list.filter((o) => !gone.has(o.id)).map((o) => (o.roomId && gone.has(o.roomId) ? { ...o, roomId: undefined } : o)));
    setSelectedIds([]);
  }

  function patchSelected(fn: (obj: FloorplanCanvasObject) => FloorplanCanvasObject, key?: string) {
    if (!primary) return;
    const ids = new Set(validSelected.filter((id) => objectsRef.current.find((o) => o.id === id)?.type === primary.type));
    commitObjects((list) => list.map((o) => (ids.has(o.id) ? fn(o) : o)), key ? `${key}:${primary.id}` : undefined);
    // Renamed with the room selected: the template's name is the same name.
    if (primary.type === "room" && ids.size === 1) {
      const renamed = objectsRef.current.find((o): o is FloorplanRoomObject => o.id === primary.id && o.type === "room");
      if (renamed && renamed.name !== primary.name) setName(renamed.name ?? "");
    }
  }

  function reorderSelected(where: "front" | "back") {
    if (!validSelected.length) return;
    const ids = new Set(validSelected);
    commitObjects((list) => {
      const picked = list.filter((o) => ids.has(o.id));
      const rest = list.filter((o) => !ids.has(o.id));
      return where === "front" ? [...rest, ...picked] : [...picked, ...rest];
    });
  }

  /* ---------- tracing ---------- */

  /** Load an image (or a PDF's first page) to trace over, then ask for its scale. */
  async function loadTraceImage(file: File) {
    setTraceBusy(true);
    setError("");
    try {
      const image = await prepareTraceImage(file);
      const form = new FormData();
      form.append("file", image.blob, `${file.name.replace(/\.[^.]+$/, "") || "floor-plan"}.jpg`);
      const res = await fetch("/api/floorplans/trace", { method: "POST", body: form });
      if (!res.ok) throw new Error(await readResponseError(res, "Could not load the image."));
      const { key } = (await res.json()) as { key: string };
      // Until its scale is set, it fills most of the view.
      const rect = viewportRef.current?.getBoundingClientRect();
      const k = Math.min(((rect?.width ?? 800) * 0.8) / view.zoom / image.width, ((rect?.height ?? 600) * 0.8) / view.zoom / image.height);
      const c = viewCentre();
      const width = image.width * k;
      const height = image.height * k;
      setTrace({ key, x: c.x - width / 2, y: c.y - height / 2, width, height, opacity: traceRef.current?.opacity ?? 0.5 });
      setDirty(true);
      startScaling();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the image.");
    } finally {
      setTraceBusy(false);
    }
  }

  function startScaling() {
    setScaling({ a: null, b: null, hover: null });
    setScaleLength("");
    setRoomDraw(false);
    setMeasureMode(false);
    setPanTool(false);
    setSelectedIds([]);
    const t = traceRef.current;
    if (t?.hidden) setTrace({ ...t, hidden: undefined });
  }

  /** Shift keeps the line level or upright, as walls on a plan usually are. */
  function pickScalePoint(p: Point, shift: boolean) {
    setScaling((s) => (!s || !s.a || s.b ? { a: p, b: null, hover: null } : { ...s, b: shift ? snapAngle(s.a, p, 90) : p, hover: null }));
    requestAnimationFrame(() => scaleInputRef.current?.focus({ preventScroll: true }));
  }

  function applyScale() {
    const t = traceRef.current;
    const metres = parseMetres(scaleLength);
    if (!t || !scaling?.a || !scaling.b || !metres) return;
    const { a, b } = scaling;
    const between = Math.hypot(b.x - a.x, b.y - a.y);
    if (between * view.zoom < 4) {
      setError("Pick two points further apart.");
      return;
    }
    // Scaled about the first point, so it stays under the pointer.
    const k = (metres * UPM) / between;
    setTrace({ ...t, x: a.x + (t.x - a.x) * k, y: a.y + (t.y - a.y) * k, width: t.width * k, height: t.height * k, scaled: true });
    setScaling(null);
    setDirty(true);
    setNotice(room ? "Scale set." : "Scale set. Now draw the walls over the image: Room → Draw a room (R).");
    requestAnimationFrame(() => zoomToFit());
  }

  function patchTrace(patch: Partial<RoomTrace>) {
    const t = traceRef.current;
    if (!t) return;
    setTrace({ ...t, ...patch });
    setDirty(true);
  }

  /** The image and, while setting its scale, the line between the picked points (in plan units). */
  function renderTrace() {
    const inv = 1 / view.zoom;
    const end = scaling?.b ?? scaling?.hover;
    return (
      <>
        {trace && !trace.hidden ? (
          <img
            className="fp-trace"
            src={traceImageUrl(trace.key)}
            alt=""
            draggable={false}
            style={{ left: trace.x, top: trace.y, width: trace.width, height: trace.height, opacity: trace.opacity ?? 0.5 }}
          />
        ) : null}
        {scaling?.a ? (
          <svg className="fp-trace-scale" width={1} height={1} aria-hidden="true">
            {end ? <line x1={scaling.a.x} y1={scaling.a.y} x2={end.x} y2={end.y} strokeWidth={2 * inv} strokeDasharray={scaling.b ? undefined : `${6 * inv} ${4 * inv}`} /> : null}
            {[scaling.a, scaling.b].map((p, i) => (p ? <circle key={i} cx={p.x} cy={p.y} r={4 * inv} strokeWidth={1.5 * inv} /> : null))}
          </svg>
        ) : null}
      </>
    );
  }

  /* ---------- save ---------- */

  /** Save the room; false when it couldn't be (nothing to save yet, or the save failed). */
  async function save(): Promise<boolean> {
    // Named here, or on the room itself while it was selected: either counts.
    const roomName = name.trim() || room?.name?.trim() || "";
    if (!roomName) {
      setError("Give the room a name first.");
      return false;
    }
    if (roomCount !== 1 || !room) {
      setError(roomCount ? "A room template holds one room. Delete the extra rooms first." : "Draw the room's walls first.");
      return false;
    }
    const fixtures = objectsRef.current.filter((o) => o.id !== room.id && isFixtureType(o));
    const content = templateContentFromPlan({ ...room, name: roomName }, fixtures, UPM);
    const next: FloorplanRoomTemplate = {
      id: template?.id ?? (params.roomId === "new" ? crypto.randomUUID() : params.roomId),
      name: roomName,
      version: template?.version ?? 1,
      updatedAt: new Date().toISOString(),
      notes: notes.trim() || undefined,
      ...content
    };
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/floorplans/venues/${encodeURIComponent(venueId)}/rooms`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        // Moving the left or top wall moves the room's origin; its place on the venue map follows.
        body: JSON.stringify({
          ...next,
          // Kept relative to the room, which is saved with its origin at 0,0.
          trace: trace ? { ...trace, x: Math.round((trace.x - room.x) * 1000) / 1000, y: Math.round((trace.y - room.y) * 1000) / 1000 } : null,
          ...(template && (room.x !== template.room.x || room.y !== template.room.y)
            ? { mapShift: { x: (room.x - template.room.x) / UPM, y: (room.y - template.room.y) / UPM } }
            : {})
        })
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Could not save the room."));
      const savedVenue = ((await res.json()) as { venue: FloorplanVenue }).venue;
      const saved = savedVenue.rooms.find((r) => r.id === next.id) ?? next;
      setVenue(savedVenue);
      setTemplate(saved);
      setName(roomName);
      setDirty(false);
      setNotice(
        template && saved.version > template.version
          ? `Saved as version ${saved.version}. Plans using this room will offer the update.`
          : "Saved."
      );
      // The room moved to 0,0 when saved; show it as stored so a second save compares equal. The view and
      // the undo steps move with it, so the room stays where it was on screen and Undo doesn't jump it back.
      const ids = new Set(validSelected);
      const dx = saved.room.x - room.x;
      const dy = saved.room.y - room.y;
      if (dx || dy) {
        const shift = (list: FloorplanCanvasObject[]) => list.map((o) => ({ ...o, x: o.x + dx, y: o.y + dy }) as FloorplanCanvasObject);
        pastRef.current = pastRef.current.map(shift);
        futureRef.current = futureRef.current.map(shift);
        setView((v) => ({ ...v, pan: { x: v.pan.x - dx * v.zoom, y: v.pan.y - dy * v.zoom } }));
        const t = traceRef.current;
        if (t) setTrace({ ...t, x: t.x + dx, y: t.y + dy });
      }
      setObjects(objectsOf(saved));
      setSelectedIds([...ids]);
      if (params.roomId === "new") router.replace(`/floorplans/rooms/${venueId}/${saved.id}`);
      setIsNew(false);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the room.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  useLeaveGuard(dirty, "Save your changes to this room and carry on?", { busy: saving, save });

  /* ---------- keyboard ---------- */

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  keyHandlerRef.current = (event: KeyboardEvent) => {
    const meta = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (meta && key === "s") {
      event.preventDefault();
      if (!saving && canEdit) void save();
      return;
    }
    if (scaling && event.key === "Escape") {
      event.preventDefault();
      setScaling(null);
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
    if (roomDraw) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      if (openingId && primary?.type === "room") {
        event.preventDefault();
        const id = openingId;
        patchSelected((o) => (o.type === "room" ? { ...o, openings: o.openings?.filter((x) => x.id !== id) } : o));
        setOpeningId(null);
        return;
      }
      if (validSelected.length) {
        event.preventDefault();
        deleteSelection();
      }
      return;
    }
    if (event.key === "Escape" && measureMode) {
      setMeasureMode(false);
      return;
    }
    if (event.key === "Escape") {
      if (openingId) setOpeningId(null);
      else setSelectedIds([]);
      return;
    }
    if (event.key.startsWith("Arrow") && validSelected.length) {
      event.preventDefault();
      const step = event.shiftKey ? GRID : 1;
      const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      // As a drag does: the room takes its fixtures with it.
      const ids = new Set(movingObjects(validSelected, objectsRef.current).keys());
      if (!ids.size) return;
      commitObjects((list) => list.map((o) => (ids.has(o.id) ? ({ ...o, x: o.x + dx, y: o.y + dy } as FloorplanCanvasObject) : o)), "nudge");
      return;
    }
    if (!event.altKey && !event.shiftKey && (key === "v" || key === "h" || key === "r" || key === "m")) {
      setScaling(null);
      if (key === "r") startRoomDraw();
      else if (key === "m") {
        setMeasureMode((v) => !v);
        setRoomDraw(false);
        setPanTool(false);
      } else {
        setRoomDraw(false);
        setMeasureMode(false);
        setPanTool(key === "h");
      }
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

  function presetItem(id: string, icon?: ReactNode, hint?: string) {
    const preset = presets.find((p) => p.id === id);
    if (!preset) return null;
    return (
      <MenuItem key={id} icon={icon} hint={hint} onSelect={() => addPreset(id)}>
        {preset.label}
      </MenuItem>
    );
  }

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

  const size = room
    ? (() => {
        const b = roomLocalBounds(room);
        const f = (v: number) => (v / UPM).toFixed(1).replace(/\.0$/, "");
        return `${f(b.maxX - b.minX)} × ${f(b.maxY - b.minY)} m · ${(polygonArea(room.points) / (UPM * UPM)).toFixed(0)} m²`;
      })()
    : null;
  const venueHref = `/venues/${encodeURIComponent(venueId)}`;
  const fixtureCount = room ? objects.filter((o) => o.id !== room.id && isFixtureType(o)).length : 0;

  return (
    <main className="page page--wide">
      <header className="page-header">
        <div className="page-header-text">
          <p className="field-hint" style={{ margin: 0 }}>
            <Link className="text-link" href="/venues">
              Venues
            </Link>{" "}
            ›{" "}
            <Link className="text-link" href={venueHref}>
              {venue?.name ?? "…"}
            </Link>{" "}
            › Floor plan
          </p>
          <h1>{name.trim() || (isNew ? "New room" : "Room")}</h1>
        </div>
        <div className="page-header-actions">
          <Link href={venueHref} className="btn">
            <ArrowLeft size={15} aria-hidden /> Back
          </Link>
          {canEdit ? (
            <button type="button" className="btn-primary" disabled={saving || !venue} onClick={() => void save()} title="Save the room (⌘S)">
              <Save size={15} aria-hidden /> {saving ? "Saving…" : dirty || isNew ? "Save room" : "Saved"}
            </button>
          ) : null}
        </div>
      </header>

      <div className="editor">
        <section className="card editor-canvas-card editor-canvas-card--tracing">
          <div className="toolbar" role="toolbar" aria-label="Room tools">
            <div className="toolbar-add">
              <MenuButton className="toolbar-btn" icon={<Shapes size={15} aria-hidden />} label="Room" title="Draw the walls and add fixtures">
                <MenuItem
                  icon={<PencilRuler size={15} />}
                  hint={room ? "Delete the room to draw it again" : "Click round the walls corner by corner"}
                  shortcut="R"
                  disabled={Boolean(room)}
                  onSelect={startRoomDraw}
                >
                  Draw a room…
                </MenuItem>
                {room ? null : presetItem("room", <Square size={15} />, "18 × 12 m, then drag its corners")}
                <MenuItem
                  icon={<ImagePlus size={15} />}
                  hint={trace ? "Swap the image you're tracing over" : "Load a floor plan or screenshot to draw the walls over"}
                  disabled={traceBusy}
                  onSelect={() => traceFileRef.current?.click()}
                >
                  {trace ? "Replace the image to trace…" : "Trace from an image…"}
                </MenuItem>
                <MenuSeparator />
                {FIXTURE_PRESET_IDS.map((id) => presetItem(id))}
                {furniture
                  .filter((f) => f.kind === "item")
                  .map((f) => presetItem(`furniture:${f.id}`, undefined, furnitureSizeText(f)))}
              </MenuButton>
              <button type="button" className="toolbar-btn" onClick={() => addPreset("text")} title="Add a text label">
                <Type size={15} aria-hidden /> Text
              </button>
            </div>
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
                className={`icon-btn${!panTool && !roomDraw && !measureMode ? " icon-btn--on" : ""}`}
                aria-pressed={!panTool && !roomDraw && !measureMode}
                onClick={() => {
                  setPanTool(false);
                  setRoomDraw(false);
                  setMeasureMode(false);
                  setScaling(null);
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
                  setMeasureMode(false);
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
                disabled={Boolean(room) && !roomDraw}
                onClick={() => (roomDraw ? setRoomDraw(false) : startRoomDraw())}
                title={room ? "The room is drawn: drag its corners to change it" : "Draw a room: click round the walls corner by corner (R)"}
                aria-label="Draw a room"
              >
                <PencilRuler size={16} />
              </button>
              <button
                type="button"
                className={`icon-btn${measureMode ? " icon-btn--on" : ""}`}
                aria-pressed={measureMode}
                onClick={() => {
                  setMeasureMode((v) => !v);
                  setRoomDraw(false);
                  setPanTool(false);
                  setScaling(null);
                }}
                title="Measure: drag between two points (M)"
                aria-label="Measure"
              >
                <RulerDimensionLine size={16} />
              </button>
              <button type="button" className="icon-btn" onClick={zoomToFit} title="Zoom to fit" aria-label="Zoom to fit">
                <Maximize size={16} />
              </button>
            </div>
          </div>
          <FloorplanCanvas
            objects={objects}
            selectedIds={validSelected}
            onSelect={setSelectedIds}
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
            onLive={(next) => {
              setObjects(next);
              setDirty(true);
            }}
            roomDraw={roomDraw}
            measureMode={measureMode}
            onRoomDrawn={onRoomDrawn}
            openingId={openingId}
            onSelectOpening={setOpeningId}
            roomNames={roomNames}
            underlay={renderTrace()}
            onPickPoint={scaling ? pickScalePoint : undefined}
            onPickHover={
              scaling
                ? (p, shift) => setScaling((s) => (s?.a && !s.b ? { ...s, hover: shift ? snapAngle(s.a, p, 90) : p } : s))
                : undefined
            }
            emptyHint={
              trace ? null : (
                <span>
                  Draw the room&apos;s walls with <strong>Room → Draw a room</strong> (R), or trace them over a floor plan with{" "}
                  <strong>Room → Trace from an image</strong>. Then add doors, windows and fixtures.
                </span>
              )
            }
          />
          {scaling ? (
            // The steps sit on the canvas, where the clicking happens, whatever the window's size.
            <div className="fp-trace-banner" role="status">
              {scaling.b ? (
                <>
                  <label htmlFor="trace-length">How long is that in real life?</label>
                  <input
                    id="trace-length"
                    ref={scaleInputRef}
                    inputMode="decimal"
                    value={scaleLength}
                    placeholder="e.g. 12.5"
                    onChange={(e) => setScaleLength(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        applyScale();
                      }
                    }}
                  />
                  <span>m</span>
                  <button type="button" className="btn-sm btn-primary" disabled={!parseMetres(scaleLength)} onClick={applyScale}>
                    Set the scale
                  </button>
                </>
              ) : (
                <span>
                  {!scaling.a
                    ? "Click one end of something you know the length of, such as a wall."
                    : "Now click the other end. Hold Shift to keep the line straight."}
                </span>
              )}
              <button type="button" className="btn-sm" onClick={() => setScaling(null)}>
                {trace?.scaled ? "Cancel" : "Skip for now"}
              </button>
            </div>
          ) : null}
          <input
            ref={traceFileRef}
            type="file"
            accept={TRACE_ACCEPT}
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void loadTraceImage(file);
            }}
          />
        </section>

        <aside className="editor-side">
          {primary ? (
            <Inspector
              key={primary.id}
              primary={primary}
              selectionCount={validSelected.length}
              tableGuests={null}
              totalGuests={0}
              gridSize={GRID}
              unitsPerMetre={UPM}
              onPatch={patchSelected}
              openingId={openingId}
              onOpeningId={setOpeningId}
              onDelete={deleteSelection}
              onOrder={reorderSelected}
              doorways={doorways}
            />
          ) : (
            <Section title="Room template" description={size ?? "No walls yet"}>
              <div className="stack">
                <Field label="Name" hint="As it appears when adding a room to a plan.">
                  <input
                    value={name}
                    placeholder="e.g. The Orangery"
                    onChange={(e) => {
                      const v = e.target.value;
                      setName(v);
                      setDirty(true);
                      if (room) setObjects(objectsRef.current.map((o) => (o.id === room.id ? { ...o, name: v.trim() || undefined } : o)));
                    }}
                  />
                </Field>
                <Field label="Notes" hint="For you: access, power, load-in. Not printed.">
                  <textarea
                    rows={4}
                    value={notes}
                    onChange={(e) => {
                      setNotes(e.target.value);
                      setDirty(true);
                    }}
                  />
                </Field>
                <p className="field-hint" style={{ margin: 0 }}>
                  {room
                    ? `${room.openings?.length ?? 0} ${room.openings?.length === 1 ? "door or window" : "doors and windows"} · ${fixtureCount} fixture${fixtureCount === 1 ? "" : "s"}. Select the room to add doors and windows.`
                    : "Draw the walls first. Pillars, bars, stages and keep-clear zones go in from the Room menu."}
                  {template ? ` Version ${template.version}.` : ""}
                </p>
              </div>
            </Section>
          )}
          {primary ? null : (
            <Section
              title="Trace from an image"
              description={trace ? (scaling ? "Setting the scale" : trace.scaled ? "To scale" : "Not to scale yet") : "A floor plan, screenshot or PDF"}
            >
              <div className="stack">
                {scaling ? (
                  <p className="field-hint" style={{ margin: 0 }}>
                    Pick two points on the image a known distance apart, then type the real distance. The steps are on the plan.
                  </p>
                ) : trace ? (
                  <>
                    {trace.scaled ? null : (
                      <p className="field-hint" style={{ margin: 0 }}>
                        Set the scale before drawing, so the walls come out the right length.
                      </p>
                    )}
                    <button type="button" className={`btn-sm${trace.scaled ? "" : " btn-primary"}`} onClick={startScaling}>
                      <RulerDimensionLine size={14} aria-hidden /> {trace.scaled ? "Set the scale again" : "Set the scale"}
                    </button>
                    <Field label={`Opacity: ${Math.round((trace.opacity ?? 0.5) * 100)}%`}>
                      <input
                        type="range"
                        aria-label="Image opacity"
                        min={10}
                        max={100}
                        step={5}
                        value={Math.round((trace.opacity ?? 0.5) * 100)}
                        onChange={(e) => patchTrace({ opacity: Number(e.target.value) / 100 })}
                      />
                    </Field>
                    <Switch label="Show the image" checked={!trace.hidden} onChange={(shown) => patchTrace({ hidden: shown ? undefined : true })} />
                    <div className="row">
                      <button type="button" className="btn-sm" disabled={traceBusy} onClick={() => traceFileRef.current?.click()}>
                        <ImagePlus size={14} aria-hidden /> {traceBusy ? "Loading…" : "Replace…"}
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        onClick={() => {
                          setTrace(null);
                          setDirty(true);
                        }}
                      >
                        Remove
                      </button>
                    </div>
                    <p className="field-hint" style={{ margin: 0 }}>
                      Kept with the room for next time. Only shown here, never on plans or in print.
                    </p>
                  </>
                ) : (
                  <Dropzone
                    accept={TRACE_ACCEPT}
                    disabled={traceBusy}
                    icon={<ImagePlus size={18} aria-hidden />}
                    title={traceBusy ? "Loading…" : "Load a floor plan to trace"}
                    subtitle="An image or PDF. Set its scale from one known length, then draw the walls over it."
                    onFile={(file) => void loadTraceImage(file)}
                  />
                )}
              </div>
            </Section>
          )}
        </aside>
      </div>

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

