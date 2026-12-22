/**
 * The venue summary: an A4 print-out of what's known about a venue and some of its rooms, to hand to a
 * duty manager. Dense but easy to scan: the venue's details and contacts in a header band, its custom
 * details in a two-column table, notes in a tinted box, then a card per room (floor, size, details,
 * notes, its floor plan beside them, photos underneath).
 *
 * Everything is laid out as a list of rows first, then paginated: a row never splits, a room card can run
 * onto the next page (with a "continued" header), and a short card is kept on one page.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, type PDFEmbeddedPage, type PDFFont, type PDFImage, type PDFPage, popGraphicsState, pushGraphicsState, rgb, translate } from "pdf-lib";
import { DEFAULT_PRINT_OPTIONS, planPrintBounds, printFit, printLayout } from "@/lib/floorplans/geometry";
import { buildEmptyFloorplanDraft } from "@/lib/floorplans/model";
import { polygonArea, roomLocalBounds, roomWorldPoints } from "@/lib/floorplans/room";
import { ROOM_TEMPLATE_UNITS_PER_METRE, objectsFromTemplate, roomNamesOf } from "@/lib/floorplans/roomTemplates";
import { floorObjects, placementsOf } from "@/lib/floorplans/venueMap";
import { floorplanVenueOf, templateOf } from "@/lib/floorplans/venueRooms";
import { renderFloorplanDocumentPdf } from "@/lib/pdf/floorplanDocumentRender";
import { fitTextToFont, titleFontFor } from "@/lib/pdf/fontText";
import { embedRasterBytes } from "@/lib/pdf/imageFormat";
import { drawPhotoAnnotations } from "@/lib/pdf/photoAnnotationsDraw";
import type { FloorplanCanvasObject, FloorplanRoomObject, Venue, VenueField, VenuePhoto, VenueRoom } from "@/types";

const mm = (v: number) => (v * 72) / 25.4;
const PAGE_W = mm(210);
const PAGE_H = mm(297);
const MARGIN_X = mm(10);
const MARGIN_TOP = mm(9);
const FOOTER_H = mm(9);
const CONTENT_W = PAGE_W - MARGIN_X * 2;
const CONTENT_BOTTOM = FOOTER_H + mm(2);

type Rgb = ReturnType<typeof rgb>;
const hex = (h: string): Rgb => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const C = {
  ink: hex("#1a2430"),
  muted: hex("#56677a"),
  faint: hex("#8a97a6"),
  accent: hex("#0b5068"),
  accentText: hex("#d3e7ee"),
  rule: hex("#c5d0dc"),
  zebra: hex("#f1f4f8"),
  noteBg: hex("#fff6e0"),
  noteBar: hex("#d99a2b"),
  noteLabel: hex("#8a5a0a"),
  planBg: hex("#fbfcfe"),
  white: rgb(1, 1, 1)
};

/* Type sizes (points) and line heights. */
const BODY = 8.5;
const BODY_LH = BODY * 1.26;
const LABEL = 7.5;
const LABEL_LH = LABEL * 1.28;
const SMALL = 6.5;
const ROW_PAD_Y = 2.4;
const CELL_PAD_X = 4;
const COL_GAP = 8;

type Fonts = { regular: PDFFont; bold: PDFFont; italic: PDFFont; title: PDFFont };

export interface VenueSummaryOptions {
  /** Rooms to print, in this order. */
  roomIds: string[];
  photos: boolean;
  plans: boolean;
  /** The venue map: the floors the printed rooms are on. */
  map: boolean;
}

export interface VenueSummaryInput {
  venue: Venue;
  options: VenueSummaryOptions;
  logo: Uint8Array | null;
  /** A photo's bytes, or null when it can't be read (it's left out). */
  loadPhoto: (key: string) => Promise<Uint8Array | null>;
  printedAt?: Date;
}

/* ---------- text ---------- */

/** Wrap text to `width`, keeping its own line breaks; a word too long for a line is broken. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of text.replace(/\r\n?/g, "\n").split("\n")) {
    const words = para.replace(/[ \t]+/g, " ").trim().split(" ").filter(Boolean);
    if (!words.length) {
      out.push("");
      continue;
    }
    let line = "";
    for (let word of words) {
      const trial = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(trial, size) <= width) {
        line = trial;
        continue;
      }
      if (line) out.push(line);
      // Break a word wider than the whole line.
      while (font.widthOfTextAtSize(word, size) > width && word.length > 1) {
        let n = word.length - 1;
        while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > width) n -= 1;
        out.push(word.slice(0, n));
        word = word.slice(n);
      }
      line = word;
    }
    out.push(line);
  }
  // Blank lines at either end say nothing.
  while (out.length > 1 && !out[out.length - 1]) out.pop();
  while (out.length > 1 && !out[0]) out.shift();
  return out;
}

/** What's left of `text` after the first `taken` lines `wrap` makes of it, with its own line breaks kept. */
function notesAfter(text: string, taken: number, font: PDFFont, size: number, width: number): string {
  const paras = text.replace(/\r\n?/g, "\n").split("\n");
  while (paras.length > 1 && !paras[0].trim()) paras.shift();
  let left = taken;
  for (let i = 0; i < paras.length; i += 1) {
    const lines = wrap(paras[i], font, size, width);
    if (left < lines.length) return [lines.slice(left).join(" "), ...paras.slice(i + 1)].join("\n").trim();
    left -= lines.length;
  }
  return "";
}

/** One line, cut short with an ellipsis if it doesn't fit. */
function ellipsize(text: string, font: PDFFont, size: number, width: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (font.widthOfTextAtSize(flat, size) <= width) return flat;
  let n = flat.length;
  while (n > 0 && font.widthOfTextAtSize(`${flat.slice(0, n).trimEnd()}…`, size) > width) n -= 1;
  return n ? `${flat.slice(0, n).trimEnd()}…` : "";
}

function drawLines(page: PDFPage, lines: string[], x: number, top: number, font: PDFFont, size: number, lh: number, color: Rgb) {
  lines.forEach((line, i) => {
    if (line) page.drawText(line, { x, y: top - i * lh - size * 0.95, size, font, color });
  });
}

/* ---------- layout rows ---------- */

/** A room card's frame, and what to print at the top of a page it runs onto. */
type Card = { title: string };

type Row = {
  h: number;
  draw: (page: PDFPage, top: number) => void;
  /** Space above it, unless it starts a page. */
  gapBefore?: number;
  /** Don't end a page on this row (headings, and every row of a short card). */
  keepWithNext?: boolean;
  card?: Card;
  /** Padding at the foot of a card: dropped when there's no room for it. */
  squeeze?: boolean;
};

/** The label column for a table of fields in cells of `width`: as wide as its longest label, within limits, so values line up. */
function labelColumn(fields: VenueField[], width: number, fonts: Fonts): number {
  const widest = Math.max(0, ...fields.map((f) => fonts.bold.widthOfTextAtSize(fitTextToFont(f.label.trim(), fonts.bold), LABEL)));
  return Math.min(width * 0.4, Math.max(width * 0.2, widest + 2));
}

/** A field's label and value, in a cell of `width` with a label column of `labelW`: lines and height. */
function measureField(field: VenueField, width: number, labelW: number, fonts: Fonts) {
  const label = fitTextToFont(field.label.trim(), fonts.bold);
  const value = fitTextToFont(field.value.trim() || "—", fonts.regular);
  if (!label) {
    const lines = wrap(value, fonts.regular, BODY, width - CELL_PAD_X * 2);
    return { labelLines: [], valueLines: lines, labelW: 0, h: lines.length * BODY_LH + ROW_PAD_Y * 2 };
  }
  const labelLines = wrap(label, fonts.bold, LABEL, labelW);
  const valueLines = wrap(value, fonts.regular, BODY, width - labelW - CELL_PAD_X * 3);
  const h = Math.max(labelLines.length * LABEL_LH + 1, valueLines.length * BODY_LH) + ROW_PAD_Y * 2;
  return { labelLines, valueLines, labelW, h };
}

function drawField(page: PDFPage, m: ReturnType<typeof measureField>, x: number, top: number, fonts: Fonts) {
  const t = top - ROW_PAD_Y;
  if (m.labelLines.length) drawLines(page, m.labelLines, x + CELL_PAD_X, t - 0.9, fonts.bold, LABEL, LABEL_LH, C.muted);
  const vx = m.labelLines.length ? x + CELL_PAD_X * 2 + m.labelW : x + CELL_PAD_X;
  drawLines(page, m.valueLines, vx, t, fonts.regular, BODY, BODY_LH, C.ink);
}

/**
 * Fields as table rows, striped. With `columns: 2`, short fields sit side by side (in reading order) and
 * a long one takes a row of its own.
 */
function fieldRows(fields: VenueField[], x: number, width: number, columns: 1 | 2, fonts: Fonts, card?: Card): Row[] {
  const shown = fields.filter((f) => f.label.trim() || f.value.trim());
  const rows: Row[] = [];
  const half = (width - COL_GAP) / 2;
  const halfLabel = labelColumn(shown, half, fonts);
  // A field on a row of its own lines up with the left column's values.
  const fullLabel = columns === 2 ? halfLabel : labelColumn(shown, width, fonts);
  let i = 0;
  const stripe = () => rows.length % 2 === 0;
  while (i < shown.length) {
    const zebra = stripe();
    if (columns === 2) {
      const a = measureField(shown[i], half, halfLabel, fonts);
      const b = i + 1 < shown.length ? measureField(shown[i + 1], half, halfLabel, fonts) : null;
      const long = (m: ReturnType<typeof measureField>) => m.valueLines.length > 3;
      if (!long(a) && b && !long(b)) {
        const h = Math.max(a.h, b.h);
        rows.push({
          h,
          card,
          draw: (page, top) => {
            if (zebra) page.drawRectangle({ x, y: top - h, width, height: h, color: C.zebra });
            drawField(page, a, x, top, fonts);
            drawField(page, b, x + half + COL_GAP, top, fonts);
          }
        });
        i += 2;
        continue;
      }
      if (!long(a)) {
        // A short field on its own: keep it to the left column, so values line up.
        rows.push({
          h: a.h,
          card,
          draw: (page, top) => {
            if (zebra) page.drawRectangle({ x, y: top - a.h, width, height: a.h, color: C.zebra });
            drawField(page, a, x, top, fonts);
          }
        });
        i += 1;
        continue;
      }
    }
    const m = measureField(shown[i], width, fullLabel, fonts);
    rows.push({
      h: m.h,
      card,
      draw: (page, top) => {
        if (zebra) page.drawRectangle({ x, y: top - m.h, width, height: m.h, color: C.zebra });
        drawField(page, m, x, top, fonts);
      }
    });
    i += 1;
  }
  return rows;
}

const NOTE_PAD = 4;
const NOTE_BAR = 2.5;

/** Notes as a tinted box, a row per line so long notes can run onto the next page. */
function noteRows(lines: string[], x: number, width: number, fonts: Fonts, card?: Card, label = "Notes"): Row[] {
  if (!lines.length) return [];
  const textX = x + NOTE_BAR + NOTE_PAD + 1;
  return lines.map((line, i) => {
    const first = i === 0;
    const last = i === lines.length - 1;
    // A blank line between paragraphs is half a line.
    const lineH = line ? BODY_LH : BODY_LH * 0.5;
    const h = lineH + (first ? NOTE_PAD + LABEL_LH : 0) + (last ? NOTE_PAD : 0);
    return {
      h,
      card,
      gapBefore: first ? 3 : 0,
      // Don't leave the label alone at the foot of a page.
      keepWithNext: first && !last,
      draw: (page, top) => {
        page.drawRectangle({ x, y: top - h, width, height: h, color: C.noteBg });
        page.drawRectangle({ x, y: top - h, width: NOTE_BAR, height: h, color: C.noteBar });
        let t = top;
        if (first) {
          page.drawText(label.toUpperCase(), { x: textX, y: t - NOTE_PAD - LABEL * 0.95, size: LABEL - 0.5, font: fonts.bold, color: C.noteLabel });
          t -= NOTE_PAD + LABEL_LH;
        }
        if (line) page.drawText(line, { x: textX, y: t - BODY * 0.95, size: BODY, font: fonts.regular, color: C.ink });
      }
    };
  });
}

const noteTextWidth = (width: number) => width - NOTE_BAR - NOTE_PAD * 2 - 1;

/** A section heading over the venue's own details: small capitals in the accent colour over a rule. */
function headingRow(text: string, x: number, width: number, fonts: Fonts): Row {
  const h = LABEL_LH + 4;
  return {
    h,
    gapBefore: 7,
    keepWithNext: true,
    draw: (page, top) => {
      page.drawText(text.toUpperCase(), { x, y: top - LABEL * 0.95, size: LABEL, font: fonts.bold, color: C.accent });
      page.drawLine({ start: { x, y: top - h + 1.5 }, end: { x: x + width, y: top - h + 1.5 }, thickness: 0.9, color: C.accent });
    }
  };
}

/* ---------- photos ---------- */

type LoadedPhoto = { photo: VenuePhoto; image: PDFImage };

/** Photos in justified rows (each row filled edge to edge at about `targetH`), captions underneath. */
function photoRows(photos: LoadedPhoto[], x: number, width: number, targetH: number, fonts: Fonts, card?: Card): Row[] {
  const GAP = 4;
  const ratio = (p: LoadedPhoto) => p.image.width / p.image.height;
  const lines: Array<{ items: LoadedPhoto[]; h: number }> = [];
  let current: LoadedPhoto[] = [];
  for (const p of photos) {
    current.push(p);
    const sum = current.reduce((s, q) => s + ratio(q), 0);
    if (sum * targetH + GAP * (current.length - 1) >= width) {
      lines.push({ items: current, h: (width - GAP * (current.length - 1)) / sum });
      current = [];
    }
  }
  if (current.length) {
    // The last row keeps its height (not stretched across the page), unless it's too wide.
    const sum = current.reduce((s, q) => s + ratio(q), 0);
    lines.push({ items: current, h: Math.min(targetH, (width - GAP * (current.length - 1)) / sum) });
  }
  return lines.map(({ items, h }, i) => {
    const captioned = items.some((p) => p.photo.caption?.trim());
    const capH = captioned ? SMALL * 1.5 : 0;
    return {
      h: h + capH + GAP,
      card,
      gapBefore: i === 0 ? 4 : 0,
      draw: (page, top) => {
        let px = x;
        for (const p of items) {
          const w = h * ratio(p);
          page.drawImage(p.image, { x: px, y: top - h, width: w, height: h });
          drawPhotoAnnotations(page, p.photo, { x: px, top, w, h }, fonts.bold);
          page.drawRectangle({ x: px, y: top - h, width: w, height: h, borderColor: C.rule, borderWidth: 0.5 });
          const caption = p.photo.caption?.trim();
          if (caption) {
            const line = ellipsize(fitTextToFont(caption, fonts.italic), fonts.italic, SMALL, w);
            page.drawText(line, { x: px, y: top - h - SMALL * 1.15, size: SMALL, font: fonts.italic, color: C.muted });
          }
          px += w + GAP;
        }
      }
    };
  });
}

/* ---------- floor plans ---------- */

type RoomPlan = {
  page: PDFEmbeddedPage;
  ratio: number;
  /** A point in plan units as a fraction of the drawing: 0–1 across from the left, 0–1 up from the bottom. */
  at: (x: number, y: number) => { u: number; v: number };
};

/**
 * A room's floor plan, drawn by the floor plan printer (so it looks as it does on plans) and cropped to
 * the room: the room on its own, its name left off (the card says it), doors labelled with where they lead.
 */
async function roomPlan(pdf: PDFDocument, venue: Venue, room: VenueRoom): Promise<RoomPlan | null> {
  const template = templateOf(room);
  if (!template) return null;
  const fv = floorplanVenueOf(venue);
  const placed = objectsFromTemplate(fv, template, ROOM_TEMPLATE_UNITS_PER_METRE, { x: 0, y: 0 });
  return drawnPlan(pdf, [{ ...placed.room, hideName: true }, ...placed.fixtures], roomNamesOf([fv]), room.name);
}

/**
 * Plan objects (at the template scale) drawn by the floor plan printer, cropped to them and embedded
 * here, so rooms and maps look as they do on plans.
 */
async function drawnPlan(pdf: PDFDocument, objects: FloorplanCanvasObject[], roomNames: Record<string, string>, title: string): Promise<RoomPlan | null> {
  const upm = ROOM_TEMPLATE_UNITS_PER_METRE;
  const doc = buildEmptyFloorplanDraft(title);
  doc.objects = objects;
  const bounds = planPrintBounds(doc.objects, upm);
  if (!bounds) return null;
  const orientation = bounds.maxX - bounds.minX >= bounds.maxY - bounds.minY ? "landscape" : "portrait";
  doc.canvas = { ...doc.canvas, paperSize: "A4", orientation, unitsPerMetre: upm };
  doc.print = { ...DEFAULT_PRINT_OPTIONS, legend: false, scaleBar: false };
  doc.metadata = { ...doc.metadata, title };
  const bytes = await renderFloorplanDocumentPdf(doc, { roomNames });

  // Where the printer put the room (as it works it out), plus room for door labels around it.
  const layout = printLayout("A4", orientation, false);
  const fit = printFit(bounds, layout, null);
  const toX = (v: number) => layout.contentLeft + (v - fit.frame.minX) * fit.scale;
  const toY = (v: number) => layout.contentBottom + layout.contentHeight - (v - fit.frame.minY) * fit.scale;
  const pad = 14;
  const box = {
    left: Math.max(layout.margin + 1.5, toX(bounds.minX) - pad),
    right: Math.min(layout.width - layout.margin - 1.5, toX(bounds.maxX) + pad),
    bottom: Math.max(layout.margin + 1.5, toY(bounds.maxY) - pad),
    top: Math.min(layout.bodyTop - 1.5, toY(bounds.minY) + pad)
  };
  const source = await PDFDocument.load(bytes);
  const page = await pdf.embedPage(source.getPage(0), box);
  const w = box.right - box.left;
  const h = box.top - box.bottom;
  return { page, ratio: w / h, at: (x, y) => ({ u: (toX(x) - box.left) / w, v: (toY(y) - box.bottom) / h }) };
}

/* ---------- the venue map ---------- */

type FloorMap = {
  name: string;
  plan: RoomPlan;
  /** Outlines (plan units) of the rooms in this summary, when only some of the floor's rooms are. */
  highlight: Array<Array<{ x: number; y: number }>>;
};

/**
 * The venue map: each floor that has one of the printed rooms on it, with every room on that floor (so
 * you can see where the printed rooms are), named, doors labelled with where they lead.
 */
async function floorMaps(pdf: PDFDocument, venue: Venue, roomIds: string[]): Promise<FloorMap[]> {
  const floors = venue.floorplan?.floors ?? [];
  const placements = placementsOf(venue, floors);
  const printed = new Set(roomIds);
  const names = roomNamesOf([floorplanVenueOf(venue)]);
  const out: FloorMap[] = [];
  for (const floor of floors) {
    if (!venue.rooms.some((r) => printed.has(r.id) && placements[r.id]?.floorId === floor.id)) continue;
    const objects = floorObjects(venue, placements, floor.id);
    const plan = await drawnPlan(pdf, objects, names, floor.name);
    if (!plan) continue;
    const rooms = objects.filter((o): o is FloorplanRoomObject => o.type === "room");
    const some = rooms.filter((r) => printed.has(r.id));
    out.push({ name: floor.name, plan, highlight: some.length < rooms.length ? some.map(roomWorldPoints) : [] });
  }
  return out;
}

const MAP_MAX_H = mm(105);
const MAP_GAP = 8;
/** Two floors share a row when each keeps at least this share of the size it would print at alone. */
const MAP_PAIR_KEEP = 0.55;

/** A row per floor, or per two narrow floors; each with its name above. */
function mapRows(maps: FloorMap[], fonts: Fonts): Row[] {
  const rows: Row[] = [];
  const captionH = LABEL_LH + 3;
  const size = (m: FloorMap, w: number) => {
    let width = w;
    let height = width / m.plan.ratio;
    if (height > MAP_MAX_H) {
      height = MAP_MAX_H;
      width = height * m.plan.ratio;
    }
    return { width, height };
  };
  const halfW = (CONTENT_W - MAP_GAP) / 2;
  // Side by side when both floors keep most of their size at half the width (tall or squarish floors do).
  const pairs = (a: FloorMap, b: FloorMap) => [a, b].every((m) => size(m, halfW).width >= size(m, CONTENT_W).width * MAP_PAIR_KEEP);
  for (let i = 0; i < maps.length; ) {
    const pair = maps[i + 1] && pairs(maps[i], maps[i + 1]) ? [maps[i], maps[i + 1]] : [maps[i]];
    i += pair.length;
    const cellW = (CONTENT_W - MAP_GAP * (pair.length - 1)) / pair.length;
    const sized = pair.map((m) => ({ m, ...size(m, cellW) }));
    const h = captionH + Math.max(...sized.map((s) => s.height));
    rows.push({
      h,
      gapBefore: 4,
      draw: (page, top) =>
        sized.forEach(({ m, width, height }, k) => {
          const x = MARGIN_X + k * (cellW + MAP_GAP);
          const name = ellipsize(fitTextToFont(m.name, fonts.bold), fonts.bold, LABEL + 0.5, cellW);
          page.drawText(name, { x, y: top - (LABEL + 0.5) * 0.95, size: LABEL + 0.5, font: fonts.bold, color: C.muted });
          if (m.highlight.length) {
            const note = "· rooms in this summary are shaded";
            const nx = x + fonts.bold.widthOfTextAtSize(name, LABEL + 0.5) + 4;
            if (nx + fonts.italic.widthOfTextAtSize(note, SMALL + 0.5) <= x + cellW) {
              page.drawText(note, { x: nx, y: top - (LABEL + 0.5) * 0.95, size: SMALL + 0.5, font: fonts.italic, color: C.faint });
            }
          }
          const y = top - captionH - height;
          page.drawRectangle({ x, y, width, height, color: C.planBg, borderColor: C.rule, borderWidth: 0.6 });
          page.drawPage(m.plan.page, { x, y, width, height });
          // Over the drawing: a tint and a heavier outline on the rooms this summary covers.
          for (const outline of m.highlight) {
            const path = outline
              .map((pt, j) => {
                const { u, v } = m.plan.at(pt.x, pt.y);
                return `${j ? "L" : "M"}${(x + u * width).toFixed(2)} ${(-(y + v * height)).toFixed(2)}`;
              })
              .join(" ");
            page.drawSvgPath(`${path} Z`, { x: 0, y: 0, color: C.accent, opacity: 0.16, borderColor: C.accent, borderWidth: 1.4, borderOpacity: 0.85 });
          }
        })
    });
  }
  return rows;
}

function sizeText(room: VenueRoom): string {
  const shape = room.floorplan?.room;
  if (!shape) return "";
  const k = ROOM_TEMPLATE_UNITS_PER_METRE;
  const b = roomLocalBounds(shape);
  const fmt = (v: number) => (v >= 10 ? v.toFixed(0) : v.toFixed(1));
  return `${fmt((b.maxX - b.minX) / k)} × ${fmt((b.maxY - b.minY) / k)} m · ${(polygonArea(shape.points) / (k * k)).toFixed(0)} m²`;
}

function floorName(venue: Venue, room: VenueRoom): string {
  const at = room.floorplan?.mapPosition;
  return (at && venue.floorplan?.floors.find((f) => f.id === at.floorId)?.name) || "";
}

/* ---------- room cards ---------- */

const CARD_PAD = 5;
/** A room's floor plan is drawn between these heights, to suit what's printed beside it. */
const PLAN_MIN_H = mm(36);
const PLAN_MAX_H = mm(62);
const CARD_HEAD_H = 17;
/** A card no taller than this is kept on one page. */
const KEEP_CARD_H = 200;

function cardHeader(title: string, sub: string, fonts: Fonts, card: Card, continued = false): Row {
  const h = continued ? 13 : CARD_HEAD_H;
  const size = continued ? 8 : 10;
  return {
    h,
    card,
    gapBefore: continued ? 0 : 8,
    keepWithNext: true,
    draw: (page, top) => {
      page.drawRectangle({ x: MARGIN_X, y: top - h, width: CONTENT_W, height: h, color: C.accent });
      const subText = continued ? "continued" : sub;
      const subW = subText ? fonts.regular.widthOfTextAtSize(subText, 7.5) : 0;
      const name = ellipsize(title, fonts.bold, size, CONTENT_W - CARD_PAD * 3 - subW);
      const baseline = top - h / 2 - size * 0.35;
      page.drawText(name, { x: MARGIN_X + CARD_PAD + 1, y: baseline, size, font: fonts.bold, color: C.white });
      if (subText) {
        page.drawText(subText, {
          x: MARGIN_X + CONTENT_W - CARD_PAD - subW,
          y: top - h / 2 - 7.5 * 0.35,
          size: 7.5,
          font: continued ? fonts.italic : fonts.regular,
          color: C.accentText
        });
      }
    }
  };
}

function roomRows(venue: Venue, room: VenueRoom, plan: RoomPlan | null, photos: LoadedPhoto[], fonts: Fonts): Row[] {
  const title = fitTextToFont(room.name, fonts.bold);
  const card: Card = { title };
  const sub = fitTextToFont([floorName(venue, room), sizeText(room)].filter(Boolean).join(" · "), fonts.regular);
  const x = MARGIN_X + CARD_PAD;
  const width = CONTENT_W - CARD_PAD * 2;
  const fields = room.fields.filter((f) => f.label.trim() || f.value.trim());
  const notes = fitTextToFont(room.notes?.trim() ?? "", fonts.regular);
  const body: Row[] = [];

  let restFields = fields;
  let restNotes = notes;
  if (plan) {
    // The plan on the right; details, then notes, beside it until they reach its foot; the rest full width.
    // As tall as what's beside it, within limits: a plan never leaves a big empty space, and a long list
    // of details doesn't blow it up past the size it reads well at.
    const contentH = (w: number) =>
      fieldRows(fields, x, w, 1, fonts).reduce((s, r) => s + r.h, 0) +
      (notes ? wrap(notes, fonts.regular, BODY, noteTextWidth(w)).length * BODY_LH + NOTE_PAD * 2 + LABEL_LH + 3 : 0);
    const maxW = width * 0.45;
    const guessH = contentH(width - maxW * 0.85 - COL_GAP);
    const planW = Math.min(maxW, Math.min(PLAN_MAX_H, Math.max(PLAN_MIN_H, guessH)) * plan.ratio);
    const planH = planW / plan.ratio;
    const leftW = width - planW - COL_GAP;
    const beside: Row[] = [];
    let used = 0;
    let n = 0;
    // One column, so a row per field.
    const narrow = fieldRows(fields, x, leftW, 1, fonts);
    while (n < narrow.length && used < planH) {
      beside.push(narrow[n]);
      used += narrow[n].h;
      n += 1;
    }
    restFields = fields.slice(n);
    // Notes start beside the plan only when no details are left over and a few lines fit.
    if (!restFields.length && notes && planH - used > BODY_LH * 3 + NOTE_PAD * 2) {
      const lines = wrap(notes, fonts.regular, BODY, noteTextWidth(leftW));
      const fitLines = Math.max(1, Math.floor((planH - used - 3 - NOTE_PAD * 2 - LABEL_LH) / BODY_LH));
      const take = lines.length <= fitLines + 1 ? lines.length : fitLines;
      const rows = noteRows(lines.slice(0, take), x, leftW, fonts, undefined, take < lines.length ? "Notes (continued below)" : "Notes");
      rows.forEach((r) => (used += r.h + (r.gapBefore ?? 0)));
      beside.push(...rows.map((r) => ({ ...r, h: r.h + (r.gapBefore ?? 0) })));
      // What's left of the notes runs on below, at full width.
      restNotes = take < lines.length ? notesAfter(notes, take, fonts.regular, BODY, noteTextWidth(leftW)) : "";
    }
    if (!beside.length) {
      beside.push({
        h: BODY_LH + ROW_PAD_Y * 2,
        draw: (page, top) => page.drawText("No details recorded.", { x: x + CELL_PAD_X, y: top - ROW_PAD_Y - BODY * 0.95, size: BODY, font: fonts.italic, color: C.faint })
      });
      used = beside[0].h;
    }
    const h = Math.max(planH, used);
    body.push({
      h,
      card,
      gapBefore: CARD_PAD,
      draw: (page, top) => {
        let t = top;
        for (const r of beside) {
          const g = r.gapBefore ?? 0;
          r.draw(page, t - g);
          t -= r.h;
        }
        const px = x + width - planW;
        page.drawRectangle({ x: px, y: top - planH, width: planW, height: planH, color: C.planBg, borderColor: C.rule, borderWidth: 0.6 });
        page.drawPage(plan.page, { x: px, y: top - planH, width: planW, height: planH });
      }
    });
  }

  const after: Row[] = [];
  if (restFields.length) after.push(...fieldRows(restFields, x, width, 2, fonts, card));
  if (restNotes) {
    const label = restNotes === notes ? "Notes" : "Notes (continued)";
    after.push(...noteRows(wrap(restNotes, fonts.regular, BODY, noteTextWidth(width)), x, width, fonts, card, label));
  }
  if (!plan && !after.length && !photos.length) {
    after.push({
      h: BODY_LH + ROW_PAD_Y * 2,
      card,
      draw: (page, top) => page.drawText("No details recorded.", { x: x + CELL_PAD_X, y: top - ROW_PAD_Y - BODY * 0.95, size: BODY, font: fonts.italic, color: C.faint })
    });
  }
  after.push(...photoRows(photos, x, width, mm(30), fonts, card));
  if (after.length && !plan) after[0] = { ...after[0], gapBefore: CARD_PAD };
  else if (after.length && after[0].gapBefore == null) after[0] = { ...after[0], gapBefore: 4 };
  body.push(...after);

  const rows = [cardHeader(title, sub, fonts, card), ...body, { h: CARD_PAD, card, squeeze: true, draw: () => undefined }];
  const total = rows.reduce((s, r) => s + r.h + (r.gapBefore ?? 0), 0);
  // A short card stays in one piece.
  return total <= KEEP_CARD_H ? rows.map((r, i) => (i < rows.length - 2 ? { ...r, keepWithNext: true } : r)) : rows;
}

/* ---------- light rooms, as tiles ---------- */

const TILES_PER_ROW = 3;
const TILE_GAP = 6;
const TILE_W = (CONTENT_W - TILE_GAP * (TILES_PER_ROW - 1)) / TILES_PER_ROW;
const TILE_INNER = TILE_W - CARD_PAD * 2;
const TILE_HEAD_H = 15;
const TILE_PLAN_MAX_H = mm(42);
const TILE_MAX_FIELDS = 4;
const TILE_MAX_NOTE_LINES = 3;

/** A room with little to say (a few details, short notes, no photos) prints as a tile, a third of the page wide. */
function isLightRoom(room: VenueRoom, photos: LoadedPhoto[], fonts: Fonts): boolean {
  if (photos.length) return false;
  if (room.fields.filter((f) => f.label.trim() || f.value.trim()).length > TILE_MAX_FIELDS) return false;
  const notes = room.notes?.trim();
  return !notes || wrap(fitTextToFont(notes, fonts.regular), fonts.regular, BODY, noteTextWidth(TILE_INNER)).length <= TILE_MAX_NOTE_LINES;
}

type Tile = { h: number; draw: (page: PDFPage, x: number, top: number, h: number) => void };

function roomTile(venue: Venue, room: VenueRoom, plan: RoomPlan | null, fonts: Fonts): Tile {
  const title = fitTextToFont(room.name, fonts.bold);
  const sub = fitTextToFont([floorName(venue, room), sizeText(room)].filter(Boolean).join(" · "), fonts.regular);
  const subH = sub ? SMALL * 1.5 + 2 : 0;
  // Laid out at x = 0, then moved to the tile's place when drawn.
  const fields = fieldRows(room.fields, 0, TILE_INNER, 1, fonts);
  const notes = fitTextToFont(room.notes?.trim() ?? "", fonts.regular);
  const noteList = notes ? noteRows(wrap(notes, fonts.regular, BODY, noteTextWidth(TILE_INNER)), 0, TILE_INNER, fonts) : [];
  const body = [...fields, ...noteList];
  let planW = 0;
  let planH = 0;
  if (plan) {
    planW = TILE_INNER;
    planH = planW / plan.ratio;
    if (planH > TILE_PLAN_MAX_H) {
      planH = TILE_PLAN_MAX_H;
      planW = planH * plan.ratio;
    }
  }
  const empty = !body.length && !plan;
  const bodyH = body.reduce((s, r) => s + r.h + (r.gapBefore ?? 0), 0) + (empty ? BODY_LH + ROW_PAD_Y * 2 : 0);
  const h = TILE_HEAD_H + subH + CARD_PAD + bodyH + (plan ? (body.length ? 4 : 0) + planH : 0) + CARD_PAD;
  return {
    h,
    draw: (page, x, top, rowH) => {
      page.drawRectangle({ x, y: top - TILE_HEAD_H, width: TILE_W, height: TILE_HEAD_H, color: C.accent });
      page.drawText(ellipsize(title, fonts.bold, 8.5, TILE_W - CARD_PAD * 2), {
        x: x + CARD_PAD,
        y: top - TILE_HEAD_H / 2 - 8.5 * 0.35,
        size: 8.5,
        font: fonts.bold,
        color: C.white
      });
      let t = top - TILE_HEAD_H;
      if (sub) {
        page.drawRectangle({ x, y: t - subH, width: TILE_W, height: subH, color: C.zebra });
        page.drawText(ellipsize(sub, fonts.regular, SMALL + 0.5, TILE_INNER), { x: x + CARD_PAD, y: t - subH / 2 - (SMALL + 0.5) * 0.35, size: SMALL + 0.5, font: fonts.regular, color: C.muted });
        t -= subH;
      }
      t -= CARD_PAD;
      // Rows were laid out at x = 0: move the origin for them.
      page.pushOperators(pushGraphicsState(), translate(x + CARD_PAD, 0));
      for (const r of body) {
        t -= r.gapBefore ?? 0;
        r.draw(page, t);
        t -= r.h;
      }
      if (empty) page.drawText("No details recorded.", { x: CELL_PAD_X, y: t - ROW_PAD_Y - BODY * 0.95, size: BODY, font: fonts.italic, color: C.faint });
      page.pushOperators(popGraphicsState());
      if (plan) {
        // At the foot of the tile, so the plans along a row line up.
        t = top - rowH + CARD_PAD + planH;
        const px = x + CARD_PAD + (TILE_INNER - planW) / 2;
        page.drawRectangle({ x: px, y: t - planH, width: planW, height: planH, color: C.planBg, borderColor: C.rule, borderWidth: 0.6 });
        page.drawPage(plan.page, { x: px, y: t - planH, width: planW, height: planH });
      }
      page.drawRectangle({ x, y: top - rowH, width: TILE_W, height: rowH, borderColor: C.accent, borderWidth: 0.8, borderOpacity: 0.55 });
    }
  };
}

/** Tiles in rows of three; each row stays on one page. */
function tileRows(tiles: Tile[]): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < tiles.length; i += TILES_PER_ROW) {
    const group = tiles.slice(i, i + TILES_PER_ROW);
    const h = Math.max(...group.map((t) => t.h));
    rows.push({
      h,
      gapBefore: 8,
      draw: (page, top) => group.forEach((t, k) => t.draw(page, MARGIN_X + k * (TILE_W + TILE_GAP), top, h))
    });
  }
  return rows;
}

/* ---------- page header ---------- */

async function firstPageHeader(pdf: PDFDocument, venue: Venue, logoBytes: Uint8Array | null, fonts: Fonts) {
  const logo = logoBytes ? await embedRasterBytes(pdf, logoBytes) : null;
  const logoBox = { w: mm(32), h: mm(16) };
  const logoSize = logo ? (() => {
    const k = Math.min(logoBox.w / logo.width, logoBox.h / logo.height);
    return { w: logo.width * k, h: logo.height * k };
  })() : null;

  const rightW = mm(62);
  const leftX = MARGIN_X + (logoSize ? logoSize.w + mm(4) : 0);
  const midW = CONTENT_W - (leftX - MARGIN_X) - rightW - mm(4);
  const title = titleFontFor([venue.name], fonts.title, fonts.bold);
  let titleSize = 17;
  const name = fitTextToFont(venue.name, title);
  while (titleSize > 12 && title.widthOfTextAtSize(name, titleSize) > midW) titleSize -= 0.5;
  const nameLines = wrap(name, title, titleSize, midW).slice(0, 2);
  const address = fitTextToFont((venue.address ?? "").split(/\n+/).map((s) => s.trim().replace(/,$/, "")).filter(Boolean).join(", "), fonts.regular);
  const addressLines = address ? wrap(address, fonts.regular, BODY, midW).slice(0, 3) : [];

  const contacts: Array<[string, string]> = (
    [
      ["Phone", venue.phone],
      ["Email", venue.email]
    ] as const
  )
    .filter(([, v]) => v?.trim())
    .map(([k, v]) => [k, fitTextToFont(v!.trim(), fonts.regular)]);

  const leftH = nameLines.length * titleSize * 1.12 + (addressLines.length ? 2 + addressLines.length * BODY_LH : 0);
  const rightH = LABEL_LH + 2 + contacts.length * BODY_LH;
  const h = Math.max(leftH, rightH, logoSize?.h ?? 0) + 6;

  return {
    h,
    draw(page: PDFPage, printed: string) {
      const top = PAGE_H - MARGIN_TOP;
      if (logo && logoSize) page.drawImage(logo, { x: MARGIN_X, y: top - (h - 6) / 2 - logoSize.h / 2, width: logoSize.w, height: logoSize.h });
      let t = top;
      nameLines.forEach((line) => {
        page.drawText(line, { x: leftX, y: t - titleSize * 0.92, size: titleSize, font: title, color: C.accent });
        t -= titleSize * 1.12;
      });
      if (addressLines.length) drawLines(page, addressLines, leftX, t - 2, fonts.regular, BODY, BODY_LH, C.muted);

      const rx = PAGE_W - MARGIN_X - rightW;
      page.drawText("VENUE SUMMARY", { x: rx, y: top - LABEL * 0.95, size: LABEL, font: fonts.bold, color: C.accent });
      const printedW = fonts.regular.widthOfTextAtSize(printed, SMALL);
      page.drawText(printed, { x: PAGE_W - MARGIN_X - printedW, y: top - LABEL * 0.95, size: SMALL, font: fonts.regular, color: C.faint });
      let ct = top - LABEL_LH - 2;
      for (const [k, v] of contacts) {
        page.drawText(k, { x: rx, y: ct - BODY * 0.95, size: LABEL, font: fonts.bold, color: C.muted });
        page.drawText(ellipsize(v, fonts.regular, BODY, rightW - 30), { x: rx + 30, y: ct - BODY * 0.95, size: BODY, font: fonts.regular, color: C.ink });
        ct -= BODY_LH;
      }
      page.drawRectangle({ x: MARGIN_X, y: top - h - 1, width: CONTENT_W, height: 2, color: C.accent });
    }
  };
}

const RUNNING_HEAD_H = 15;

function runningHeader(page: PDFPage, venueName: string, fonts: Fonts) {
  const top = PAGE_H - MARGIN_TOP;
  const name = ellipsize(fitTextToFont(venueName, fonts.bold), fonts.bold, 9, CONTENT_W - 100);
  page.drawText(name, { x: MARGIN_X, y: top - 9, size: 9, font: fonts.bold, color: C.accent });
  const label = "Venue summary";
  page.drawText(label, { x: PAGE_W - MARGIN_X - fonts.regular.widthOfTextAtSize(label, 7.5), y: top - 8.5, size: 7.5, font: fonts.regular, color: C.muted });
  page.drawLine({ start: { x: MARGIN_X, y: top - RUNNING_HEAD_H + 2 }, end: { x: PAGE_W - MARGIN_X, y: top - RUNNING_HEAD_H + 2 }, thickness: 0.9, color: C.accent });
}

function footer(page: PDFPage, n: number, total: number, printed: string, fonts: Fonts) {
  const y = FOOTER_H - mm(3);
  page.drawLine({ start: { x: MARGIN_X, y: FOOTER_H }, end: { x: PAGE_W - MARGIN_X, y: FOOTER_H }, thickness: 0.4, color: C.rule });
  page.drawText(printed, { x: MARGIN_X, y, size: SMALL, font: fonts.regular, color: C.faint });
  const label = `Page ${n} of ${total}`;
  page.drawText(label, { x: PAGE_W - MARGIN_X - fonts.regular.widthOfTextAtSize(label, SMALL), y, size: SMALL, font: fonts.regular, color: C.faint });
}

/* ---------- pagination ---------- */

type Placed = { row: Row; top: number };

function paginate(rows: Row[], firstTop: number, nextTop: number, fonts: Fonts): Placed[][] {
  const pages: Placed[][] = [[]];
  let y = firstTop;
  const page = () => pages[pages.length - 1];
  const place = (row: Row, gap: number) => {
    page().push({ row, top: y - gap });
    y -= gap + row.h;
  };
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const started = page().length > 0;
    const gap = started ? (row.gapBefore ?? 0) : 0;
    if (row.squeeze) {
      if (y - gap - row.h >= CONTENT_BOTTOM) place(row, gap);
      continue;
    }
    // Room for this row and every row it must stay with.
    let need = gap + row.h;
    for (let j = i; rows[j]?.keepWithNext && rows[j + 1] && !rows[j + 1].squeeze; j += 1) need += (rows[j + 1].gapBefore ?? 0) + rows[j + 1].h;
    const fitsHere = (h: number) => y - h >= CONTENT_BOTTOM;
    // A group taller than a whole page can't stay together: then only the row itself has to fit.
    const groupFitsOnAPage = need - gap <= nextTop - CONTENT_BOTTOM - CARD_HEAD_H;
    const breakHere = groupFitsOnAPage ? !fitsHere(need) : !fitsHere(gap + row.h);
    if (started && breakHere) {
      const prev = page()[page().length - 1]?.row;
      pages.push([]);
      y = nextTop;
      // A card running onto this page says so at the top.
      if (row.card && prev?.card === row.card && !row.squeeze) place(cardHeader(row.card.title, "", fonts, row.card, true), 0);
      place(row, row.card && prev?.card === row.card ? Math.min(row.gapBefore ?? 0, 3) + 2 : 0);
      continue;
    }
    place(row, gap);
  }
  return pages.filter((p) => p.length);
}

/** Frames round each card's part on a page (header and padding included). */
function drawCardFrames(page: PDFPage, placed: Placed[]) {
  let i = 0;
  while (i < placed.length) {
    const card = placed[i].row.card;
    if (!card) {
      i += 1;
      continue;
    }
    const top = placed[i].top;
    let bottom = top - placed[i].row.h;
    while (i < placed.length && placed[i].row.card === card) {
      bottom = placed[i].top - placed[i].row.h;
      i += 1;
    }
    page.drawRectangle({ x: MARGIN_X, y: bottom, width: CONTENT_W, height: top - bottom, borderColor: C.accent, borderWidth: 0.8, borderOpacity: 0.55 });
  }
}

/* ---------- the document ---------- */

async function loadFonts(pdf: PDFDocument): Promise<Fonts> {
  const dir = path.join(process.cwd(), "lib", "fonts");
  const read = (file: string) => readFile(path.join(dir, file));
  const [regular, bold, italic, title] = await Promise.all([
    read("OpenSans-Regular.ttf"),
    read("OpenSans-Bold.ttf"),
    read("OpenSans-Italic.ttf"),
    read("Sora-SemiBold.ttf")
  ]);
  const embed = (bytes: Uint8Array) => pdf.embedFont(bytes, { subset: true });
  return { regular: await embed(regular), bold: await embed(bold), italic: await embed(italic), title: await embed(title) };
}

export async function renderVenueSummaryPdf(input: VenueSummaryInput): Promise<Uint8Array> {
  const { venue, options } = input;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`${venue.name} – venue summary`);
  pdf.setCreator("Event Collateral");
  const fonts = await loadFonts(pdf);

  const images = new Map<string, PDFImage | null>();
  async function loadPhotos(list: VenuePhoto[] | undefined): Promise<LoadedPhoto[]> {
    if (!options.photos || !list?.length) return [];
    const out: LoadedPhoto[] = [];
    for (const photo of list) {
      if (!images.has(photo.key)) {
        const bytes = await input.loadPhoto(photo.key).catch(() => null);
        images.set(photo.key, bytes ? await embedRasterBytes(pdf, bytes) : null);
      }
      const image = images.get(photo.key);
      if (image) out.push({ photo, image });
    }
    return out;
  }

  const header = await firstPageHeader(pdf, venue, input.logo, fonts);
  const rows: Row[] = [];

  // The venue's own details.
  const venueFields = venue.fields.filter((f) => f.label.trim() || f.value.trim());
  if (venueFields.length) {
    rows.push(headingRow("Key details", MARGIN_X, CONTENT_W, fonts), ...fieldRows(venueFields, MARGIN_X, CONTENT_W, 2, fonts));
  }
  const notes = fitTextToFont(venue.notes?.trim() ?? "", fonts.regular);
  if (notes) rows.push(...noteRows(wrap(notes, fonts.regular, BODY, noteTextWidth(CONTENT_W)), MARGIN_X, CONTENT_W, fonts).map((r, i) => (i === 0 ? { ...r, gapBefore: 7 } : r)));
  if (options.map) {
    const maps = await floorMaps(pdf, venue, options.roomIds).catch((error) => {
      console.warn("Venue summary: couldn't draw the venue map", error);
      return [];
    });
    if (maps.length) rows.push(headingRow(maps.length === 1 ? "Venue map" : `Venue map (${maps.length} floors)`, MARGIN_X, CONTENT_W, fonts), ...mapRows(maps, fonts));
  }
  const venuePhotos = await loadPhotos(venue.photos);
  if (venuePhotos.length) rows.push(headingRow("Photos", MARGIN_X, CONTENT_W, fonts), ...photoRows(venuePhotos, MARGIN_X, CONTENT_W, mm(36), fonts));

  // Rooms, in the order asked for.
  const rooms = options.roomIds.map((id) => venue.rooms.find((r) => r.id === id)).filter((r): r is VenueRoom => r != null);
  if (rooms.length) {
    const heading = headingRow(rooms.length === 1 ? "Room" : `Rooms (${rooms.length})`, MARGIN_X, CONTENT_W, fonts);
    rows.push({ ...heading, gapBefore: 10 });
  }
  // Rooms with little to say go in rows of tiles; the rest get a card each. Order is kept.
  let tiles: Tile[] = [];
  const roomStart = rows.length;
  const flushTiles = () => {
    rows.push(...tileRows(tiles));
    tiles = [];
  };
  for (const room of rooms) {
    const plan = options.plans ? await roomPlan(pdf, venue, room).catch((error) => (console.warn("Venue summary: couldn't draw a floor plan", error), null)) : null;
    const photos = await loadPhotos(room.photos);
    if (isLightRoom(room, photos, fonts)) {
      tiles.push(roomTile(venue, room, plan, fonts));
      continue;
    }
    flushTiles();
    rows.push(...roomRows(venue, room, plan, photos, fonts));
  }
  flushTiles();
  // The first room sits right under the Rooms heading.
  if (rows[roomStart]) rows[roomStart] = { ...rows[roomStart], gapBefore: 3 };
  if (!rows.length) {
    rows.push({
      h: BODY_LH * 2,
      gapBefore: 10,
      draw: (page, top) =>
        page.drawText("Nothing else is recorded for this venue yet.", { x: MARGIN_X, y: top - BODY * 1.5, size: BODY, font: fonts.italic, color: C.faint })
    });
  }

  const firstTop = PAGE_H - MARGIN_TOP - header.h - 4;
  const nextTop = PAGE_H - MARGIN_TOP - RUNNING_HEAD_H - 2;
  const pages = paginate(rows, firstTop, nextTop, fonts);
  const when = input.printedAt ?? new Date();
  const printed = `Printed ${when.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" })}`;
  pages.forEach((placed, i) => {
    const page = pdf.addPage([PAGE_W, PAGE_H]);
    page.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: PAGE_H, color: C.white });
    if (i === 0) header.draw(page, printed);
    else runningHeader(page, venue.name, fonts);
    for (const { row, top } of placed) row.draw(page, top);
    drawCardFrames(page, placed);
    footer(page, i + 1, pages.length, printed, fonts);
  });
  if (!pages.length) {
    const page = pdf.addPage([PAGE_W, PAGE_H]);
    header.draw(page, printed);
    footer(page, 1, 1, printed, fonts);
  }
  return pdf.save();
}
