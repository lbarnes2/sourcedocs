"use client";

import { Circle, Eraser, Minus, MousePointer2, MoveUpRight, PenLine, Plus, Redo2, Square, Sticker, Trash2, Type, Undo2 } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, createElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Modal } from "@/app/components/ui";
import {
  ANNOTATION_COLORS,
  MAX_ANNOTATIONS,
  MAX_LABEL_CHARS,
  type HandleId,
  type Point,
  annotationAt,
  annotationBox,
  annotationHandles,
  annotationSizes,
  annotationsAlong,
  boxBetween,
  constrain,
  contrastColor,
  fitLabel,
  labelFits,
  moveAnnotation,
  resizeAnnotation,
  roundAnnotation,
  simplifyStroke
} from "@/lib/venues/annotations";
import { ANNOTATION_SYMBOL_IDS, type AnnotationSymbolId, annotationSymbol } from "@/lib/venues/annotationSymbols";
import { venuePhotoUrl } from "@/lib/venues/photoFile";
import type { PhotoAnnotation, VenuePhoto } from "@/types";
import { AnnotationMark, useMeasureText } from "./AnnotationLayer";

type Tool = "select" | "pen" | "erase" | "ellipse" | "rect" | "arrow" | "line" | "text" | "symbol";

const TOOLS: Array<{ id: Tool; label: string; Icon: typeof Circle }> = [
  { id: "select", label: "Select", Icon: MousePointer2 },
  { id: "pen", label: "Draw", Icon: PenLine },
  { id: "erase", label: "Erase", Icon: Eraser },
  { id: "ellipse", label: "Circle", Icon: Circle },
  { id: "rect", label: "Box", Icon: Square },
  { id: "arrow", label: "Arrow", Icon: MoveUpRight },
  { id: "line", label: "Line", Icon: Minus },
  { id: "text", label: "Label", Icon: Type },
  { id: "symbol", label: "Symbols", Icon: Sticker }
];

const HINTS: Record<Tool, string> = {
  select: "Tap a mark to move, resize or recolour it.",
  pen: "Draw on the photo.",
  erase: "Swipe over marks to rub them out.",
  ellipse: "Drag around something to circle it.",
  rect: "Drag to draw a box.",
  arrow: "Drag towards what you're pointing at.",
  line: "Drag to draw a line.",
  text: "Tap where the label goes.",
  symbol: "Drag a symbol onto the photo, or tap it."
};

type Gesture = { pointerId: number; from: Point; client: Point; moved: boolean } & (
  | { kind: "pen"; points: Point[] }
  | { kind: "shape"; type: "ellipse" | "rect" | "line" | "arrow" }
  | { kind: "label" }
  | { kind: "erase"; last: Point; reach: number; ids: Set<string> }
  | { kind: "move"; original: PhotoAnnotation; wasSelected: boolean }
  | { kind: "resize"; original: PhotoAnnotation; handle: HandleId; grab: Point }
  | { kind: "pan"; view: View }
);

/** How far in, and the photo point in the middle of the window. */
type View = { zoom: number; x: number; y: number };
type History = { past: PhotoAnnotation[][]; now: PhotoAnnotation[]; future: PhotoAnnotation[][]; key: string | null };

const MAX_ZOOM = 6;

/** Kept from one photo to the next. */
const remembered = { color: ANNOTATION_COLORS[0].value as string, thick: false, custom: "#1d6fe0", pencilOnly: false, fingersDraw: false };

const isPreset = (color: string) => ANNOTATION_COLORS.some((c) => c.value === color);
const hasText = (a: PhotoAnnotation) => a.type !== "text" || Boolean(a.text.trim());
/** A fire exit is always green. */
const hasOwnColor = (a: PhotoAnnotation) => a.type === "symbol" && Boolean(annotationSymbol(a.symbol).color);
const typing = (el: EventTarget | null) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;

/**
 * Marks up a photo, full screen. Every change goes to the page straight away through `onChange`, so the
 * page's own unsaved-changes warnings cover it; Cancel puts the photo back as it was.
 *
 * Once an Apple Pencil touches the photo, fingers only move and zoom, so a resting palm leaves no marks.
 */
export function PhotoAnnotator({
  photo,
  onChange,
  onDone,
  onClose,
  saving
}: {
  photo: VenuePhoto;
  onChange: (patch: Pick<VenuePhoto, "annotations" | "caption">) => void;
  onDone: () => void;
  onClose: () => void;
  saving: boolean;
}) {
  const [original] = useState({ annotations: photo.annotations, caption: photo.caption });
  const [history, setHistory] = useState<History>({ past: [], now: photo.annotations ?? [], future: [], key: null });
  const [tool, setTool] = useState<Tool>("select");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [color, setColor] = useState(remembered.color);
  const [custom, setCustom] = useState(remembered.custom);
  const [thick, setThick] = useState(remembered.thick);
  const [pencilOnly, setPencilOnly] = useState(remembered.pencilOnly);
  /** The mark being drawn, moved or resized, until the pointer lifts. */
  const [live, setLive] = useState<PhotoAnnotation | null>(null);
  /** Marks the eraser has touched, gone for good when the pointer lifts. */
  const [erased, setErased] = useState<ReadonlySet<string>>(new Set());
  const [ghost, setGhost] = useState<{ symbol: AnnotationSymbolId; x: number; y: number } | null>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ zoom: 1, x: photo.width / 2, y: photo.height / 2 });

  const svg = useRef<SVGSVGElement | null>(null);
  const labelInput = useRef<HTMLInputElement | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const liveRef = useRef<PhotoAnnotation | null>(null);
  const touches = useRef(new Map<number, Point>());
  const pinch = useRef<{ distance: number; at: Point; zoom: number } | null>(null);
  const symbolDrag = useRef<{ from: Point; dragged: boolean } | null>(null);
  const measure = useMeasureText();
  const sizes = annotationSizes(photo);

  const list = history.now;
  const selected = list.find((a) => a.id === selectedId) ?? null;
  const shown = live ? (list.some((a) => a.id === live.id) ? list.map((a) => (a.id === live.id ? live : a)) : [...list, live]) : list;
  const shownSelected = live && live.id === selectedId ? live : selected;
  const full = list.length >= MAX_ANNOTATIONS;

  /* ---------- the view ---------- */

  useLayoutEffect(() => {
    const el = svg.current;
    if (!el) return;
    const measureStage = () => setStage({ w: el.clientWidth, h: el.clientHeight });
    measureStage();
    const observer = new ResizeObserver(measureStage);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const fit = Math.min(stage.w / photo.width, stage.h / photo.height) || 1;
  /** Kept so the photo fills the window as far as it can. */
  const settle = (v: View): View => {
    const zoom = Math.min(Math.max(v.zoom, 1), MAX_ZOOM);
    const along = (at: number, size: number, room: number) => {
      const half = room / (fit * zoom) / 2;
      return half * 2 >= size ? size / 2 : Math.min(Math.max(at, half), size - half);
    };
    return { zoom, x: along(v.x, photo.width, stage.w), y: along(v.y, photo.height, stage.h) };
  };
  const seen = settle(view);
  const k = fit * seen.zoom;
  const offset = { x: stage.w / 2 - seen.x * k, y: stage.h / 2 - seen.y * k };

  function toPhoto(client: Point, keepInside = false): Point {
    const rect = svg.current!.getBoundingClientRect();
    const p = { x: (client.x - rect.left - offset.x) / k, y: (client.y - rect.top - offset.y) / k };
    if (!keepInside) return p;
    return { x: Math.min(Math.max(p.x, 0), photo.width), y: Math.min(Math.max(p.y, 0), photo.height) };
  }

  /** Zoom so the photo point `at` sits under `client`. */
  function zoomAbout(at: Point, client: Point, zoom: number) {
    const rect = svg.current!.getBoundingClientRect();
    const z = Math.min(Math.max(zoom, 1), MAX_ZOOM);
    setView(settle({ zoom: z, x: at.x - (client.x - rect.left - stage.w / 2) / (fit * z), y: at.y - (client.y - rect.top - stage.h / 2) / (fit * z) }));
  }

  function zoomBy(factor: number) {
    setView(settle({ ...seen, zoom: seen.zoom * factor }));
  }

  const onWheel = useRef<(e: WheelEvent) => void>(() => undefined);
  onWheel.current = (e) => {
    e.preventDefault();
    const client = { x: e.clientX, y: e.clientY };
    // Browsers report a trackpad pinch as a wheel with Ctrl held.
    if (e.ctrlKey || e.metaKey) zoomAbout(toPhoto(client), client, seen.zoom * Math.exp(-e.deltaY * 0.01));
    else setView(settle({ ...seen, x: seen.x + e.deltaX / k, y: seen.y + e.deltaY / k }));
  };
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => onWheel.current(e);
    // Without this, iPadOS takes quick Pencil strokes for handwriting (Scribble) and they go missing.
    const touch = (e: TouchEvent) => e.preventDefault();
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("touchmove", touch, { passive: false });
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("touchmove", touch);
    };
  }, []);

  /* ---------- changes ---------- */

  function publish(next: PhotoAnnotation[]) {
    const kept = next.filter(hasText);
    onChange({ annotations: kept.length ? kept : undefined, caption: photo.caption });
  }

  /** Changes in a row with the same `key` (typing a label, sliding through colours) undo as one. */
  function commit(next: PhotoAnnotation[], key: string | null = null) {
    const joins = key != null && key === history.key;
    setHistory({ past: joins ? history.past : [...history.past, list], now: next, future: [], key });
    publish(next);
  }

  /** Change the selection, dropping a label left empty. */
  function select(id: string | null) {
    setSelectedId(id);
    if (list.every((a) => hasText(a) || a.id === id)) return;
    const now = list.filter((a) => hasText(a) || a.id === id);
    const last = history.past[history.past.length - 1];
    // A label that never said anything leaves nothing to undo.
    const past = last && JSON.stringify(last) === JSON.stringify(now) ? history.past.slice(0, -1) : history.past;
    setHistory({ ...history, past, now, key: null });
  }

  function pickTool(next: Tool) {
    select(null);
    setTool(next);
  }

  function add(annotation: PhotoAnnotation) {
    if (full) return;
    // Typing the label carries on from placing it, so both undo together.
    commit([...list.filter(hasText), roundAnnotation(annotation)], annotation.type === "text" ? `text:${annotation.id}` : null);
    if (annotation.type === "pen") return;
    setSelectedId(annotation.id);
    if (annotation.type !== "symbol") setTool("select");
  }

  const replace = (a: PhotoAnnotation, key: string | null = null) => commit(list.map((x) => (x.id === a.id ? a : x)), key);

  function undo() {
    const last = history.past[history.past.length - 1];
    if (!last) return;
    setHistory({ past: history.past.slice(0, -1), now: last, future: [list, ...history.future], key: null });
    publish(last);
  }

  function redo() {
    const [next, ...future] = history.future;
    if (!next) return;
    setHistory({ past: [...history.past, list], now: next, future, key: null });
    publish(next);
  }

  function removeSelected() {
    if (!selected) return;
    setSelectedId(null);
    commit(list.filter((a) => a.id !== selected.id));
  }

  function applyColor(next: string) {
    setColor(next);
    remembered.color = next;
    if (!isPreset(next)) {
      setCustom(next);
      remembered.custom = next;
    }
    if (selected && !hasOwnColor(selected) && selected.color !== next) replace({ ...selected, color: next }, isPreset(next) ? null : `color:${selected.id}`);
  }

  function applyThick(next: boolean) {
    setThick(next);
    remembered.thick = next;
    if (selected && selected.type !== "text" && selected.type !== "symbol" && Boolean(selected.thick) !== next) replace({ ...selected, thick: next });
  }

  function addSymbol(symbol: AnnotationSymbolId, at?: Point) {
    let p = at;
    if (!p) {
      // Tapped: in the middle of what's showing, stepping aside from any already there.
      p = { x: seen.x, y: seen.y };
      const taken = (q: Point) => list.some((a) => a.type === "symbol" && Math.hypot(a.x - q.x, a.y - q.y) < sizes.symbol * 0.3);
      for (let i = 0; i < 8 && taken(p); i += 1) p = { x: p.x + sizes.symbol * 0.4, y: p.y + sizes.symbol * 0.4 };
    }
    const mark: PhotoAnnotation = { id: crypto.randomUUID(), type: "symbol", color, symbol, size: sizes.symbol, ...p };
    add(moveAnnotation(mark, 0, 0, photo, measure));
  }

  /* ---------- drawing ---------- */

  function setLiveMark(a: PhotoAnnotation | null) {
    liveRef.current = a;
    setLive(a);
  }

  function dropGesture() {
    gesture.current = null;
    setLiveMark(null);
    setErased(new Set());
  }

  function eraseTo(g: Extract<Gesture, { kind: "erase" }>, p: Point) {
    const touched = annotationsAlong(list, g.last, p, g.reach, photo, measure);
    g.last = p;
    if (!touched.some((a) => !g.ids.has(a.id))) return;
    for (const a of touched) g.ids.add(a.id);
    setErased(new Set(g.ids));
  }

  function shapeBetween(type: "ellipse" | "rect" | "line" | "arrow", from: Point, to: Point, id: string): PhotoAnnotation {
    const base = { id, color, ...(thick ? { thick } : {}) };
    if (type === "line" || type === "arrow") return { ...base, type, x1: from.x, y1: from.y, x2: to.x, y2: to.y };
    return { ...base, type, ...boxBetween(from, to) };
  }

  function onPointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    if (e.button !== 0 || saving) return;
    const client = { x: e.clientX, y: e.clientY };
    // Puts the on-screen keyboard away.
    if (typing(document.activeElement)) (document.activeElement as HTMLElement).blur();

    if (e.pointerType === "touch") {
      const drawing = gesture.current;
      // A palm resting while the Pencil (or mouse) draws.
      if (drawing && !touches.current.has(drawing.pointerId)) return;
      touches.current.set(e.pointerId, client);
      e.currentTarget.setPointerCapture(e.pointerId);
      if (touches.current.size > 1) {
        // A second finger means zooming, not whatever the first one had started.
        dropGesture();
        startPinch();
        return;
      }
    } else {
      if (e.pointerType === "pen") {
        touches.current.clear();
        pinch.current = null;
        if (!remembered.fingersDraw && !pencilOnly) {
          setPencilOnly(true);
          remembered.pencilOnly = true;
        }
      }
      dropGesture();
      e.currentTarget.setPointerCapture(e.pointerId);
    }

    const start = { pointerId: e.pointerId, client, from: toPhoto(client, true), moved: false };
    if (e.pointerType === "touch" && pencilOnly) {
      gesture.current = { ...start, kind: "pan", view: seen };
      return;
    }
    if (tool === "select" || tool === "symbol") {
      const p = toPhoto(client);
      const reach = (e.pointerType === "touch" ? 18 : e.pointerType === "pen" ? 12 : 7) / k;
      if (selected) {
        const handle = annotationHandles(selected, measure)
          .map((h) => ({ ...h, away: Math.hypot(h.x - p.x, h.y - p.y) }))
          .sort((a, b) => a.away - b.away)[0];
        if (handle && handle.away <= reach * 1.3) {
          gesture.current = { ...start, kind: "resize", original: selected, handle: handle.id, grab: { x: handle.x - p.x, y: handle.y - p.y } };
          return;
        }
      }
      const hit = annotationAt(list.filter(hasText), p, reach, photo, measure, selectedId);
      select(hit?.id ?? null);
      gesture.current = hit
        ? { ...start, from: p, kind: "move", original: hit, wasSelected: hit.id === selectedId }
        : { ...start, kind: "pan", view: seen };
      return;
    }
    if (tool === "erase") {
      const last = toPhoto(client);
      const g: Extract<Gesture, { kind: "erase" }> = { ...start, kind: "erase", last, reach: (e.pointerType === "touch" ? 14 : 8) / k, ids: new Set() };
      gesture.current = g;
      // Straight away, so a tap rubs out too.
      eraseTo(g, last);
      return;
    }
    if (full) return;
    if (tool === "pen") {
      gesture.current = { ...start, kind: "pen", points: [start.from] };
      setLiveMark({ id: crypto.randomUUID(), type: "pen", color, ...(thick ? { thick } : {}), points: [start.from.x, start.from.y] });
    } else if (tool === "text") gesture.current = { ...start, kind: "label" };
    else gesture.current = { ...start, kind: "shape", type: tool };
  }

  function startPinch() {
    const [a, b] = [...touches.current.values()];
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    pinch.current = { distance: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1), at: toPhoto(middle), zoom: seen.zoom };
  }

  function onPointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    const client = { x: e.clientX, y: e.clientY };
    if (touches.current.has(e.pointerId)) touches.current.set(e.pointerId, client);
    if (pinch.current) {
      if (touches.current.size < 2 || !touches.current.has(e.pointerId)) return;
      const [a, b] = [...touches.current.values()];
      const spread = Math.hypot(a.x - b.x, a.y - b.y) / pinch.current.distance;
      zoomAbout(pinch.current.at, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, pinch.current.zoom * spread);
      return;
    }
    const g = gesture.current;
    if (!g || g.pointerId !== e.pointerId) return;
    if (!g.moved) {
      // A tap is never perfectly still.
      const slack = e.pointerType === "touch" ? 8 : 4;
      if (g.kind !== "pen" && g.kind !== "erase" && Math.hypot(client.x - g.client.x, client.y - g.client.y) < slack) return;
      g.moved = true;
    }
    if (g.kind === "pen") {
      const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const ev of events.length ? events : [e.nativeEvent]) g.points.push(toPhoto({ x: ev.clientX, y: ev.clientY }, true));
      const mark = liveRef.current;
      if (mark?.type === "pen") setLiveMark({ ...mark, points: g.points.flatMap((p) => [p.x, p.y]) });
    } else if (g.kind === "erase") {
      eraseTo(g, toPhoto(client));
    } else if (g.kind === "shape") {
      const p = toPhoto(client, true);
      const to = e.shiftKey ? constrain(g.from, p, g.type === "line" || g.type === "arrow") : p;
      setLiveMark(shapeBetween(g.type, g.from, to, liveRef.current?.id ?? crypto.randomUUID()));
    } else if (g.kind === "move") {
      const p = toPhoto(client);
      setLiveMark(moveAnnotation(g.original, p.x - g.from.x, p.y - g.from.y, photo, measure));
    } else if (g.kind === "resize") {
      const p = toPhoto(client);
      setLiveMark(resizeAnnotation(g.original, g.handle, { x: p.x + g.grab.x, y: p.y + g.grab.y }, photo, measure, e.shiftKey));
    } else if (g.kind === "pan") {
      setView(settle({ ...g.view, x: g.view.x - (client.x - g.client.x) / k, y: g.view.y - (client.y - g.client.y) / k }));
    }
  }

  function onPointerUp(e: ReactPointerEvent<SVGSVGElement>) {
    touches.current.delete(e.pointerId);
    if (pinch.current) {
      if (touches.current.size < 2) pinch.current = null;
      return;
    }
    const g = gesture.current;
    if (!g || g.pointerId !== e.pointerId) return;
    const mark = liveRef.current;
    dropGesture();
    if (g.kind === "pen" && mark?.type === "pen") {
      add({ ...mark, points: simplifyStroke(g.points, photo) });
    } else if (g.kind === "erase") {
      if (g.ids.size) commit(list.filter((a) => !g.ids.has(a.id)));
    } else if (g.kind === "shape") {
      const box = mark ? annotationBox(mark, measure) : null;
      if (mark && box && Math.max(box.w, box.h) >= sizes.smallest) add(mark);
      else if (!g.moved) add(tappedShape(g.type, g.from));
    } else if (g.kind === "label") {
      const id = crypto.randomUUID();
      // Focused before this event ends: iPads only bring up the keyboard for a tap.
      flushSync(() => add(fitLabel({ id, type: "text", color, text: "", size: sizes.text, x: g.from.x, y: g.from.y - sizes.text * 0.7 }, photo, measure)));
      labelInput.current?.focus();
    } else if (g.kind === "move" && !g.moved) {
      if (g.wasSelected && g.original.type === "text") labelInput.current?.focus();
    } else if ((g.kind === "move" || g.kind === "resize") && mark) {
      replace(roundAnnotation(mark));
    }
  }

  function onPointerCancel(e: ReactPointerEvent<SVGSVGElement>) {
    touches.current.delete(e.pointerId);
    if (touches.current.size < 2) pinch.current = null;
    if (gesture.current?.pointerId === e.pointerId) dropGesture();
  }

  /** A tap with a shape tool: a middling one there, to move and resize. An arrow points at the tap. */
  function tappedShape(type: "ellipse" | "rect" | "line" | "arrow", at: Point): PhotoAnnotation {
    const size = sizes.tapped;
    const id = crypto.randomUUID();
    if (type === "line" || type === "arrow") {
      const from = { x: at.x + (at.x > size ? -size : size) * 0.8, y: at.y + (at.y > size ? -size : size) * 0.8 };
      return shapeBetween(type, from, at, id);
    }
    const half = size / 2;
    return shapeBetween(type, { x: at.x - half, y: at.y - half }, { x: at.x + half, y: at.y + half }, id);
  }

  /* ---------- keyboard ---------- */

  const onKey = useRef<(e: KeyboardEvent) => void>(() => undefined);
  onKey.current = (e) => {
    if (saving || typing(e.target)) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if ((e.key === "Delete" || e.key === "Backspace") && selected) {
      e.preventDefault();
      removeSelected();
    } else if (e.key.startsWith("Arrow") && selected && svg.current && (document.activeElement === document.body || !document.activeElement?.closest("button"))) {
      e.preventDefault();
      const step = (e.shiftKey ? 20 : 4) / k;
      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      replace(roundAnnotation(moveAnnotation(selected, dx, dy, photo, measure)), `nudge:${selected.id}`);
    }
  };
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  /* ---------- finishing ---------- */

  const changed =
    JSON.stringify(list.filter(hasText)) !== JSON.stringify(original.annotations ?? []) || (photo.caption ?? "") !== (original.caption ?? "");

  function cancel() {
    if (saving) return;
    if (changed) {
      if (!window.confirm("Discard your changes to this photo?")) return;
      onChange(original);
    }
    onClose();
  }

  /* The toolbar shows the selected mark's style, or what the next one will have. */
  const shownColorValue = selected && !hasOwnColor(selected) ? selected.color : color;
  const strokes = selected ? selected.type !== "text" && selected.type !== "symbol" : tool !== "text" && tool !== "symbol";
  const shownThick = selected && selected.type !== "text" && selected.type !== "symbol" ? Boolean(selected.thick) : thick;
  const handleR = 8 / k;
  const frame = shownSelected && shownSelected.type !== "line" && shownSelected.type !== "arrow" ? annotationBox(shownSelected, measure) : null;

  return (
    <Modal
      size="full"
      title="Annotate photo"
      onClose={cancel}
      onEscape={() => {
        if (gesture.current) dropGesture();
        else if (selectedId) select(null);
        else if (tool !== "select") setTool("select");
        else cancel();
      }}
      footer={
        <>
          <input
            className="annotator-caption"
            value={photo.caption ?? ""}
            maxLength={200}
            placeholder="Caption: what should people know?"
            aria-label="Caption"
            disabled={saving}
            onChange={(e) => onChange({ annotations: photo.annotations, caption: e.target.value })}
          />
          <button type="button" disabled={saving} onClick={cancel}>
            Cancel
          </button>
          <button type="button" className="btn-primary" disabled={saving} onClick={onDone}>
            {saving ? "Saving…" : "Done"}
          </button>
        </>
      }
    >
      <div className="annotator">
        <div className="annotator-bar">
          <div className="annotator-group" role="group" aria-label="Tools">
            {TOOLS.map(({ id, label, Icon }) => (
              <button key={id} type="button" className="annotator-tool" aria-pressed={tool === id} disabled={saving} onClick={() => pickTool(id)}>
                <Icon size={18} aria-hidden />
                <span>{label}</span>
              </button>
            ))}
          </div>
          <div className="annotator-group" role="group" aria-label="Colour">
            {ANNOTATION_COLORS.map((c) => (
              <button
                key={c.value}
                type="button"
                className="annotator-swatch"
                aria-pressed={shownColorValue === c.value}
                aria-label={c.label}
                title={c.label}
                disabled={saving}
                style={{ background: c.value }}
                onClick={() => applyColor(c.value)}
              />
            ))}
            <label className="annotator-swatch annotator-swatch--custom" data-on={!isPreset(shownColorValue)} title="Another colour">
              <span style={{ background: isPreset(shownColorValue) ? custom : shownColorValue }} />
              <input
                type="color"
                aria-label="Another colour"
                value={isPreset(shownColorValue) ? custom : shownColorValue}
                disabled={saving}
                onClick={() => {
                  // Picking the same custom colour again doesn't count as a change, so use it straight away.
                  if (isPreset(shownColorValue)) applyColor(custom);
                }}
                onChange={(e) => applyColor(e.target.value)}
              />
            </label>
          </div>
          <div className="annotator-group" role="group" aria-label="Line thickness">
            {[false, true].map((t) => (
              <button
                key={String(t)}
                type="button"
                className="annotator-weight"
                aria-pressed={strokes && shownThick === t}
                aria-label={t ? "Thick" : "Regular"}
                title={t ? "Thick lines" : "Regular lines"}
                disabled={saving || !strokes}
                onClick={() => applyThick(t)}
              >
                <i style={{ height: t ? 7 : 3 }} />
              </button>
            ))}
          </div>
          <div className="annotator-group">
            <button type="button" className="icon-btn" aria-label="Undo" title="Undo" disabled={saving || !history.past.length} onClick={undo}>
              <Undo2 size={18} />
            </button>
            <button type="button" className="icon-btn" aria-label="Redo" title="Redo" disabled={saving || !history.future.length} onClick={redo}>
              <Redo2 size={18} />
            </button>
            <button type="button" className="icon-btn btn-danger" aria-label="Delete the selected mark" title="Delete" disabled={saving || !selected} onClick={removeSelected}>
              <Trash2 size={18} />
            </button>
          </div>
        </div>

        <div className="annotator-context">
          {selected?.type === "text" ? (
            <>
              <input
                key={selected.id}
                ref={labelInput}
                value={selected.text}
                maxLength={MAX_LABEL_CHARS}
                placeholder="Type the label, e.g. Load in here"
                aria-label="Label text"
                enterKeyHint="done"
                disabled={saving}
                onChange={(e) => replace(roundAnnotation(fitLabel({ ...selected, text: e.target.value }, photo, measure)), `text:${selected.id}`)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.currentTarget.blur();
                  select(null);
                }}
              />
              {labelFits(selected, photo, measure) ? null : <span className="field-hint">Too long to fit: put the detail in the caption.</span>}
            </>
          ) : (
            <span className="field-hint">{full ? `${MAX_ANNOTATIONS} marks is the most a photo can have.` : HINTS[tool]}</span>
          )}
        </div>

        {tool === "symbol" ? (
          <div className="annotator-symbols" role="group" aria-label="Symbols">
            {ANNOTATION_SYMBOL_IDS.map((id) => (
              <button
                key={id}
                type="button"
                className="annotator-symbol"
                disabled={saving || full}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  symbolDrag.current = { from: { x: e.clientX, y: e.clientY }, dragged: false };
                }}
                onPointerMove={(e) => {
                  const drag = symbolDrag.current;
                  if (!drag) return;
                  if (!drag.dragged && Math.hypot(e.clientX - drag.from.x, e.clientY - drag.from.y) < 8) return;
                  drag.dragged = true;
                  setGhost({ symbol: id, x: e.clientX, y: e.clientY });
                }}
                onPointerUp={(e) => {
                  setGhost(null);
                  if (!symbolDrag.current?.dragged) return;
                  const p = toPhoto({ x: e.clientX, y: e.clientY });
                  if (p.x >= 0 && p.y >= 0 && p.x <= photo.width && p.y <= photo.height) addSymbol(id, p);
                }}
                onPointerCancel={() => {
                  symbolDrag.current = null;
                  setGhost(null);
                }}
                onClick={() => {
                  const dragged = symbolDrag.current?.dragged;
                  symbolDrag.current = null;
                  if (!dragged) addSymbol(id);
                }}
              >
                <SymbolBadge id={id} color={color} size={34} />
                <span>{annotationSymbol(id).label}</span>
              </button>
            ))}
          </div>
        ) : null}

        <div className="annotator-stage">
          <svg
            ref={svg}
            className={tool === "select" || tool === "symbol" ? undefined : "annotator-svg--draw"}
            role="img"
            aria-label={photo.caption?.trim() || "Photo"}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onContextMenu={(e) => e.preventDefault()}
          >
            <defs>
              <clipPath id="annotator-photo">
                <rect width={photo.width} height={photo.height} />
              </clipPath>
            </defs>
            {stage.w ? (
              <g transform={`translate(${offset.x} ${offset.y}) scale(${k})`}>
                <image href={venuePhotoUrl(photo.key)} width={photo.width} height={photo.height} preserveAspectRatio="none" />
                <g clipPath="url(#annotator-photo)">
                  {shown.filter((a) => !erased.has(a.id)).map((a) =>
                    hasText(a) ? (
                      <AnnotationMark key={a.id} annotation={a} width={photo.width} height={photo.height} measure={measure} />
                    ) : (
                      <g key={a.id} opacity={0.55}>
                        <AnnotationMark annotation={{ ...a, text: "Label" } as PhotoAnnotation} width={photo.width} height={photo.height} measure={measure} />
                      </g>
                    )
                  )}
                </g>
                {shownSelected && hasText(shownSelected) ? (
                  <g className="annotator-selection">
                    {frame ? <rect x={frame.x} y={frame.y} width={frame.w} height={frame.h} /> : null}
                    {annotationHandles(shownSelected, measure).map((h) => (
                      <circle key={h.id} cx={h.x} cy={h.y} r={handleR} />
                    ))}
                  </g>
                ) : null}
              </g>
            ) : null}
          </svg>
          {pencilOnly ? (
            <button
              type="button"
              className="btn-sm annotator-pencil"
              title="Let fingers draw too"
              onClick={() => {
                setPencilOnly(false);
                remembered.pencilOnly = false;
                remembered.fingersDraw = true;
              }}
            >
              Pencil draws, fingers move · Draw with finger
            </button>
          ) : null}
          <div className="annotator-zoom">
            <button type="button" className="icon-btn icon-btn--bordered" aria-label="Zoom out" disabled={seen.zoom <= 1} onClick={() => zoomBy(1 / 1.5)}>
              <Minus size={16} />
            </button>
            <button type="button" className="icon-btn icon-btn--bordered" aria-label="Zoom in" disabled={seen.zoom >= MAX_ZOOM} onClick={() => zoomBy(1.5)}>
              <Plus size={16} />
            </button>
          </div>
        </div>
        {ghost ? (
          <div className="annotator-ghost" style={{ left: ghost.x, top: ghost.y }} aria-hidden>
            <SymbolBadge id={ghost.symbol} color={color} size={Math.max(sizes.symbol * k, 24)} />
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

function SymbolBadge({ id, color, size }: { id: AnnotationSymbolId; color: string; size: number }) {
  const { node, color: own } = annotationSymbol(id);
  const fill = own ?? color;
  return (
    <svg viewBox="-3.8 -3.8 31.6 31.6" width={size} height={size} aria-hidden>
      <rect x={-3.8} y={-3.8} width={31.6} height={31.6} rx={5} fill={fill} />
      <g fill="none" stroke={contrastColor(fill)} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        {node.map(([tag, attrs], i) => createElement(tag, { ...attrs, key: i }))}
      </g>
    </svg>
  );
}
