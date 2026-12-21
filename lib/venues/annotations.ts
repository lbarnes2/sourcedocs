/**
 * Marks drawn over venue photos: circles, rectangles, lines, arrows, freehand, labels and symbols. All in
 * the photo's own pixels. `annotationShapes` turns a mark into simple shapes, which the page draws as SVG
 * (`app/venues/AnnotationLayer.tsx`) and the venue summary draws in the PDF
 * (`lib/pdf/photoAnnotationsDraw.ts`), so both look the same. Safe to import anywhere.
 *
 * Photos print small (30–36 mm tall) on the summary, so everything is big by default and labels and
 * symbols can't be made too small to read there.
 */
import { lucideIconPathDs } from "@/lib/pdf/lucideIconPath";
import { annotationSymbol } from "@/lib/venues/annotationSymbols";
import type { PhotoAnnotation } from "@/types";

export const MAX_ANNOTATIONS = 100;
/** What can be typed; anything longer belongs in the caption. */
export const MAX_LABEL_CHARS = 60;
/** Per freehand stroke, after simplifying. */
export const MAX_PEN_POINTS = 400;

/** Yellow because red and black both get lost in a dark room. */
export const ANNOTATION_COLORS = [
  { value: "#e02020", label: "Red" },
  { value: "#111111", label: "Black" },
  { value: "#ffd400", label: "Yellow" }
] as const;

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; w: number; h: number };
type Photo = { width: number; height: number };
/** Width of a label's text set at `size`, in the bold label font. */
export type MeasureText = (text: string, size: number) => number;

/* ---------- sizes ---------- */

/** Never tiny, so sizes don't round away to nothing on a very small image. */
const longSide = (photo: Photo) => Math.max(photo.width, photo.height, 100);

/** Default and limits for each size, in photo pixels. */
export function annotationSizes(photo: Photo) {
  const long = longSide(photo);
  return {
    stroke: long * 0.011,
    thickStroke: long * 0.02,
    text: long * 0.07,
    minText: long * 0.05,
    symbol: long * 0.14,
    minSymbol: long * 0.08,
    max: long * 0.6,
    /** A shape placed with a tap, and the smallest one drawn by dragging. */
    tapped: long * 0.2,
    smallest: long * 0.015
  };
}

/** Coordinates are kept as whole pixels: finer than anyone can see, and small to store. */
const px = (v: number) => Math.round(v);

export function roundAnnotation(a: PhotoAnnotation): PhotoAnnotation {
  switch (a.type) {
    case "ellipse":
    case "rect":
      return { ...a, x: px(a.x), y: px(a.y), w: px(a.w), h: px(a.h) };
    case "line":
    case "arrow":
      return { ...a, x1: px(a.x1), y1: px(a.y1), x2: px(a.x2), y2: px(a.y2) };
    case "pen":
      return { ...a, points: a.points.map(px) };
    default:
      return { ...a, x: px(a.x), y: px(a.y), size: px(a.size) };
  }
}

/* ---------- colour ---------- */

/** Black or white, whichever shows up against `color`: outlines, and what's on a label or badge. */
export function contrastColor(color: string): string {
  const channel = (at: number) => {
    const v = parseInt(color.slice(at, at + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.3 ? "#111111" : "#ffffff";
}

/* ---------- shapes ---------- */

export type AnnotationShape =
  /** `at`: the path is in its own units, scaled by `scale` and moved to `x`, `y` (stroke width scales too). */
  | { kind: "path"; d: string; fill?: string; stroke?: string; strokeWidth?: number; at?: { x: number; y: number; scale: number } }
  /** `y` is the baseline. */
  | { kind: "text"; text: string; x: number; y: number; size: number; fill: string };

const n = (v: number) => String(Math.round(v * 100) / 100);

function roundedRect(b: Box, r: number): string {
  const k = Math.min(r, b.w / 2, b.h / 2);
  const [x1, y1, x2, y2] = [b.x, b.y, b.x + b.w, b.y + b.h];
  return (
    `M${n(x1 + k)} ${n(y1)}L${n(x2 - k)} ${n(y1)}Q${n(x2)} ${n(y1)} ${n(x2)} ${n(y1 + k)}L${n(x2)} ${n(y2 - k)}Q${n(x2)} ${n(y2)} ${n(x2 - k)} ${n(y2)}` +
    `L${n(x1 + k)} ${n(y2)}Q${n(x1)} ${n(y2)} ${n(x1)} ${n(y2 - k)}L${n(x1)} ${n(y1 + k)}Q${n(x1)} ${n(y1)} ${n(x1 + k)} ${n(y1)}Z`
  );
}

function ellipsePath(b: Box): string {
  const [rx, ry, cy] = [Math.max(b.w / 2, 0.5), Math.max(b.h / 2, 0.5), b.y + b.h / 2];
  return `M${n(b.x)} ${n(cy)}A${n(rx)} ${n(ry)} 0 1 1 ${n(b.x + rx * 2)} ${n(cy)}A${n(rx)} ${n(ry)} 0 1 1 ${n(b.x)} ${n(cy)}Z`;
}

/** Through the middle of each pair of points, so a simplified stroke still curves. */
function penPath(points: number[]): string {
  const count = points.length / 2;
  let d = `M${n(points[0])} ${n(points[1])}`;
  // A dot: a line too short to see, drawn as its round ends.
  if (count === 1) return `${d}L${n(points[0] + 0.1)} ${n(points[1])}`;
  for (let i = 1; i < count - 1; i += 1) {
    const [x, y, nx, ny] = points.slice(i * 2, i * 2 + 4);
    d += `Q${n(x)} ${n(y)} ${n((x + nx) / 2)} ${n((y + ny) / 2)}`;
  }
  return `${d}L${n(points[count * 2 - 2])} ${n(points[count * 2 - 1])}`;
}

/** Around a label's text: wider than tall, so the text isn't tight against the ends. */
const LABEL_PAD = { x: 0.35, y: 0.2 };
/** Room for the letters themselves (capitals to descenders) as a share of the text size. */
const LABEL_LINE = 1.05;

export function labelBox(a: Extract<PhotoAnnotation, { type: "text" }>, measure: MeasureText): Box {
  return {
    x: a.x,
    y: a.y,
    w: Math.max(measure(a.text, a.size), a.size * 0.5) + a.size * LABEL_PAD.x * 2,
    h: a.size * (LABEL_LINE + LABEL_PAD.y * 2)
  };
}

/** The colour a mark really prints in: some symbols have their own. */
export function shownColor(a: PhotoAnnotation): string {
  return (a.type === "symbol" && annotationSymbol(a.symbol).color) || a.color;
}

/** The shapes that draw a mark, bottom first. Each has a thin contrasting edge, so it shows on any photo. */
export function annotationShapes(a: PhotoAnnotation, photo: Photo, measure: MeasureText): AnnotationShape[] {
  const sizes = annotationSizes(photo);
  const color = shownColor(a);
  const contrast = contrastColor(color);
  const edge = sizes.stroke * 0.3;

  if (a.type === "text") {
    const box = labelBox(a, measure);
    return [
      { kind: "path", d: roundedRect(box, a.size * 0.25), fill: color, stroke: contrast, strokeWidth: edge },
      { kind: "text", text: a.text, x: a.x + a.size * LABEL_PAD.x, y: a.y + a.size * (LABEL_PAD.y + 0.86), size: a.size, fill: contrast }
    ];
  }
  if (a.type === "symbol") {
    const half = a.size / 2;
    const scale = (a.size * 0.76) / 24;
    const at = { x: a.x - 12 * scale, y: a.y - 12 * scale, scale };
    return [
      { kind: "path", d: roundedRect({ x: a.x - half, y: a.y - half, w: a.size, h: a.size }, a.size * 0.16), fill: color, stroke: contrast, strokeWidth: edge },
      ...lucideIconPathDs(annotationSymbol(a.symbol).node).map((d) => ({ kind: "path" as const, d, stroke: contrast, strokeWidth: 2, at }))
    ];
  }

  const width = a.thick ? sizes.thickStroke : sizes.stroke;
  const stroked = (d: string): AnnotationShape[] => [
    { kind: "path", d, stroke: contrast, strokeWidth: width + edge * 2 },
    { kind: "path", d, stroke: color, strokeWidth: width }
  ];
  if (a.type === "ellipse") return stroked(ellipsePath(a));
  if (a.type === "rect") return stroked(`M${n(a.x)} ${n(a.y)}L${n(a.x + a.w)} ${n(a.y)}L${n(a.x + a.w)} ${n(a.y + a.h)}L${n(a.x)} ${n(a.y + a.h)}Z`);
  if (a.type === "pen") return stroked(penPath(a.points));
  if (a.type === "line") return stroked(`M${n(a.x1)} ${n(a.y1)}L${n(a.x2)} ${n(a.y2)}`);

  // Arrow: a solid head at the second end. A short arrow gets a smaller head, so some shaft still shows.
  const len = Math.hypot(a.x2 - a.x1, a.y2 - a.y1);
  if (len < 1) return stroked(`M${n(a.x1)} ${n(a.y1)}L${n(a.x2 + 0.1)} ${n(a.y2)}`);
  const [ux, uy] = [(a.x2 - a.x1) / len, (a.y2 - a.y1) / len];
  const head = Math.min(width * 4.2, len * 0.7);
  const [bx, by] = [a.x2 - ux * head, a.y2 - uy * head];
  const wing = head * 0.52;
  const tip = `M${n(a.x2)} ${n(a.y2)}L${n(bx - uy * wing)} ${n(by + ux * wing)}L${n(bx + uy * wing)} ${n(by - ux * wing)}Z`;
  // Into the head a little, so no gap shows between them.
  const shaft = `M${n(a.x1)} ${n(a.y1)}L${n(bx + ux * head * 0.2)} ${n(by + uy * head * 0.2)}`;
  return [
    { kind: "path", d: shaft, stroke: contrast, strokeWidth: width + edge * 2 },
    { kind: "path", d: tip, fill: contrast, stroke: contrast, strokeWidth: edge * 2 },
    { kind: "path", d: shaft, stroke: color, strokeWidth: width },
    { kind: "path", d: tip, fill: color }
  ];
}

/* ---------- geometry ---------- */

export function annotationBox(a: PhotoAnnotation, measure: MeasureText): Box {
  switch (a.type) {
    case "ellipse":
    case "rect":
      return { x: a.x, y: a.y, w: a.w, h: a.h };
    case "line":
    case "arrow":
      return { x: Math.min(a.x1, a.x2), y: Math.min(a.y1, a.y2), w: Math.abs(a.x2 - a.x1), h: Math.abs(a.y2 - a.y1) };
    case "pen": {
      const xs = a.points.filter((_, i) => i % 2 === 0);
      const ys = a.points.filter((_, i) => i % 2 === 1);
      const [x, y] = [Math.min(...xs), Math.min(...ys)];
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    case "text":
      return labelBox(a, measure);
    case "symbol":
      return { x: a.x - a.size / 2, y: a.y - a.size / 2, w: a.size, h: a.size };
  }
}

function shifted(a: PhotoAnnotation, dx: number, dy: number): PhotoAnnotation {
  if (a.type === "line" || a.type === "arrow") return { ...a, x1: a.x1 + dx, y1: a.y1 + dy, x2: a.x2 + dx, y2: a.y2 + dy };
  if (a.type === "pen") return { ...a, points: a.points.map((v, i) => v + (i % 2 ? dy : dx)) };
  return { ...a, x: a.x + dx, y: a.y + dy };
}

/** Moved, but never so far that its middle leaves the photo (it would be hard to get back). One already out can only come in. */
export function moveAnnotation(a: PhotoAnnotation, dx: number, dy: number, photo: Photo, measure: MeasureText): PhotoAnnotation {
  const b = annotationBox(a, measure);
  const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2];
  const clamp = (v: number, now: number, max: number) => Math.min(Math.max(v, Math.min(0, now)), Math.max(max, now));
  return shifted(a, clamp(cx + dx, cx, photo.width) - cx, clamp(cy + dy, cy, photo.height) - cy);
}

type Label = Extract<PhotoAnnotation, { type: "text" }>;

export function labelFits(a: Label, photo: Photo, measure: MeasureText): boolean {
  return labelBox(a, measure).w <= photo.width;
}

/** A label being typed, kept on the photo: moved in from the edge, then made smaller if it's too long. */
export function fitLabel(a: Label, photo: Photo, measure: MeasureText): Label {
  const wide = labelBox(a, measure).w;
  const size = wide > photo.width ? Math.max(Math.floor((a.size * photo.width) / wide), Math.min(a.size, annotationSizes(photo).minText)) : a.size;
  const box = labelBox({ ...a, size }, measure);
  const inside = (at: number, length: number, room: number) => Math.max(0, Math.min(at, room - length));
  return { ...a, size, x: inside(a.x, box.w, photo.width), y: inside(a.y, box.h, photo.height) };
}

export type HandleId = "nw" | "ne" | "se" | "sw" | "start" | "end" | "size";

/** Where a selected mark can be dragged to resize it. */
export function annotationHandles(a: PhotoAnnotation, measure: MeasureText): Array<Point & { id: HandleId }> {
  if (a.type === "line" || a.type === "arrow") {
    return [
      { id: "start", x: a.x1, y: a.y1 },
      { id: "end", x: a.x2, y: a.y2 }
    ];
  }
  const b = annotationBox(a, measure);
  if (a.type === "text" || a.type === "symbol") return [{ id: "size", x: b.x + b.w, y: b.y + b.h }];
  return [
    { id: "nw", x: b.x, y: b.y },
    { id: "ne", x: b.x + b.w, y: b.y },
    { id: "se", x: b.x + b.w, y: b.y + b.h },
    { id: "sw", x: b.x, y: b.y + b.h }
  ];
}

/** The second point of a drag, kept to a square (or for lines, to steps of 45°) from the first. */
export function constrain(from: Point, to: Point, line: boolean): Point {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  if (line) {
    const step = Math.PI / 4;
    const angle = Math.round(Math.atan2(dy, dx) / step) * step;
    const len = Math.hypot(dx, dy);
    return { x: from.x + Math.cos(angle) * len, y: from.y + Math.sin(angle) * len };
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: from.x + (dx < 0 ? -side : side), y: from.y + (dy < 0 ? -side : side) };
}

export function boxBetween(a: Point, b: Point): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/** `a` (as it was when the drag began) with one of its handles dragged to `to`. */
export function resizeAnnotation(a: PhotoAnnotation, handle: HandleId, to: Point, photo: Photo, measure: MeasureText, square = false): PhotoAnnotation {
  const sizes = annotationSizes(photo);
  if (a.type === "line" || a.type === "arrow") {
    const start = { x: a.x1, y: a.y1 };
    const end = { x: a.x2, y: a.y2 };
    if (handle === "start") {
      const p = square ? constrain(end, to, true) : to;
      return { ...a, x1: p.x, y1: p.y };
    }
    const p = square ? constrain(start, to, true) : to;
    return { ...a, x2: p.x, y2: p.y };
  }
  const b = annotationBox(a, measure);
  if (a.type === "text") {
    // From the top left, by however much of the label's diagonal the pointer covers.
    const k = ((to.x - b.x) * b.w + (to.y - b.y) * b.h) / (b.w * b.w + b.h * b.h);
    return { ...a, size: Math.min(Math.max(a.size * k, sizes.minText), sizes.max) };
  }
  if (a.type === "symbol") {
    const size = to.x - a.x + (to.y - a.y);
    return { ...a, size: Math.min(Math.max(size, sizes.minSymbol), sizes.max) };
  }
  const anchor = {
    x: handle === "nw" || handle === "sw" ? b.x + b.w : b.x,
    y: handle === "nw" || handle === "ne" ? b.y + b.h : b.y
  };
  const corner = square ? constrain(anchor, to, false) : to;
  if (a.type !== "pen") return { ...a, ...boxBetween(anchor, corner) };
  const from = { x: 2 * b.x + b.w - anchor.x, y: 2 * b.y + b.h - anchor.y };
  // Never squashed flat, or it couldn't be stretched back.
  const factor = (now: number, was: number) => {
    if (Math.abs(was) < 1) return 1;
    const k = now / was;
    const least = Math.min(1, sizes.smallest / Math.abs(was));
    return Math.abs(k) < least ? (k < 0 ? -least : least) : k;
  };
  const kx = factor(corner.x - anchor.x, from.x - anchor.x);
  const ky = factor(corner.y - anchor.y, from.y - anchor.y);
  return { ...a, points: a.points.map((v, i) => (i % 2 ? anchor.y + (v - anchor.y) * ky : anchor.x + (v - anchor.x) * kx)) };
}

function distanceToSegment(p: Point, x1: number, y1: number, x2: number, y2: number): number {
  const [dx, dy] = [x2 - x1, y2 - y1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.min(1, Math.max(0, ((p.x - x1) * dx + (p.y - y1) * dy) / len2)) : 0;
  return Math.hypot(p.x - x1 - t * dx, p.y - y1 - t * dy);
}

function distanceToMark(a: PhotoAnnotation, p: Point, measure: MeasureText): number {
  if (a.type === "line" || a.type === "arrow") return distanceToSegment(p, a.x1, a.y1, a.x2, a.y2);
  if (a.type === "pen") {
    if (a.points.length === 2) return Math.hypot(p.x - a.points[0], p.y - a.points[1]);
    let best = Infinity;
    for (let i = 0; i + 3 < a.points.length; i += 2) {
      best = Math.min(best, distanceToSegment(p, a.points[i], a.points[i + 1], a.points[i + 2], a.points[i + 3]));
    }
    return best;
  }
  const b = annotationBox(a, measure);
  if (a.type === "ellipse") {
    let best = Infinity;
    const at = (i: number) => {
      const t = (i / 48) * Math.PI * 2;
      return [b.x + (b.w / 2) * (1 + Math.cos(t)), b.y + (b.h / 2) * (1 + Math.sin(t))] as const;
    };
    for (let i = 0; i < 48; i += 1) best = Math.min(best, distanceToSegment(p, ...at(i), ...at(i + 1)));
    return best;
  }
  if (a.type === "rect") {
    const [x2, y2] = [b.x + b.w, b.y + b.h];
    return Math.min(
      distanceToSegment(p, b.x, b.y, x2, b.y),
      distanceToSegment(p, x2, b.y, x2, y2),
      distanceToSegment(p, x2, y2, b.x, y2),
      distanceToSegment(p, b.x, y2, b.x, b.y)
    );
  }
  // Labels and badges are solid.
  return Math.hypot(Math.max(b.x - p.x, 0, p.x - b.x - b.w), Math.max(b.y - p.y, 0, p.y - b.y - b.h));
}

/** Whether `p` is within `reach` of what's drawn (not just inside a circle or box). */
function touches(a: PhotoAnnotation, p: Point, reach: number, sizes: ReturnType<typeof annotationSizes>, measure: MeasureText): boolean {
  const half = a.type === "text" || a.type === "symbol" ? 0 : (a.thick ? sizes.thickStroke : sizes.stroke) / 2;
  return distanceToMark(a, p, measure) <= reach + half;
}

/** Every mark an eraser touches going from one point to the next, however far apart a quick swipe leaves them. */
export function annotationsAlong(list: PhotoAnnotation[], from: Point, to: Point, reach: number, photo: Photo, measure: MeasureText): PhotoAnnotation[] {
  const sizes = annotationSizes(photo);
  const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / Math.max(reach, 1)));
  const path = Array.from({ length: steps + 1 }, (_, i) => ({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }));
  return list.filter((a) => path.some((p) => touches(a, p, reach, sizes, measure)));
}

/**
 * The mark at a point, topmost first: one whose line is within `reach`, or failing that one whose inside
 * it is (the selected one first), so a mark drawn inside a circle can still be picked.
 */
export function annotationAt(list: PhotoAnnotation[], p: Point, reach: number, photo: Photo, measure: MeasureText, selectedId?: string | null): PhotoAnnotation | null {
  const sizes = annotationSizes(photo);
  const topFirst = [...list].reverse();
  const near = topFirst.find((a) => touches(a, p, reach, sizes, measure));
  if (near) return near;
  const inside = topFirst.filter((a) => {
    if (a.type !== "ellipse" && a.type !== "rect") return false;
    if (a.type === "rect") return p.x >= a.x && p.x <= a.x + a.w && p.y >= a.y && p.y <= a.y + a.h;
    return a.w > 0 && a.h > 0 && ((p.x - a.x) / a.w - 0.5) ** 2 + ((p.y - a.y) / a.h - 0.5) ** 2 <= 0.25;
  });
  return inside.find((a) => a.id === selectedId) ?? inside[0] ?? null;
}

/* ---------- freehand ---------- */

function simplifyOnce(points: Point[], tolerance: number): Point[] {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop()!;
    let far = 0;
    let at = -1;
    for (let i = from + 1; i < to; i += 1) {
      const d = distanceToSegment(points[i], points[from].x, points[from].y, points[to].x, points[to].y);
      if (d > far) [far, at] = [d, i];
    }
    if (at > 0 && far > tolerance) {
      keep[at] = 1;
      stack.push([from, at], [at, to]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** A drawn stroke as few points as look the same (Ramer–Douglas–Peucker), flattened to x, y, x, y… */
export function simplifyStroke(points: Point[], photo: Photo): number[] {
  if (points.length < 2) return points.flatMap((p) => [px(p.x), px(p.y)]);
  let tolerance = longSide(photo) * 0.0012;
  let out = simplifyOnce(points, tolerance);
  while (out.length > MAX_PEN_POINTS) {
    tolerance *= 1.6;
    out = simplifyOnce(points, tolerance);
  }
  return out.flatMap((p) => [px(p.x), px(p.y)]);
}
