import { readFile } from "node:fs/promises";
import { embedRasterDataUrl } from "@/lib/pdf/imageFormat";
import path from "node:path";
import { PDFDocument, clip, degrees, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { FloorplanDocument } from "@/types";
import { pdfPageDimensions } from "@/lib/paperSizes";
import { fitTextToFont, titleFontFor } from "@/lib/pdf/fontText";
import { hexToRgb } from "@/lib/pdf/color";
import type { PDFFont, PDFPage } from "pdf-lib";
import { floorPages, type RoomFloors } from "@/lib/floorplans/floors";
import {
  DEFAULT_FILLS,
  DEFAULT_UNITS_PER_METRE,
  OCCUPANCY_COLORS,
  OCCUPANCY_LABELS,
  OUTLINE_COLOR,
  TEXT_DEFAULT_COLOR,
  chairMetrics,
  estimateTextSize,
  fixedPointsPerUnit,
  ratioForScale,
  objectBox,
  objectBodyBounds,
  planPrintBounds,
  occupancyStatus,
  printFit,
  printLayout,
  resolvePrintOptions,
  rotatePoint,
  seatOffsets,
  tableSeatCount,
  tableShape,
  type OccupancyStatus
} from "@/lib/floorplans/geometry";
import { planTotals } from "@/lib/floorplans/checks";
import { doorLeafPath, outsideReach, roomOpenings, roomWalls, wallRunsPath } from "@/lib/floorplans/openings";
import { MOVED_NAME_SIZE_M, roomWorldPoints } from "@/lib/floorplans/room";
import {
  borrowedOpenings,
  doorLinks,
  isBorrowedOpening,
  linkKey,
  openPartitions,
  planOpeningLabels,
  roomSpaces,
  withBorrowedOpenings,
  type RoomNames
} from "@/lib/floorplans/spaces";
import { seatingNameBand, seatingPositions, seatingSeats } from "@/lib/floorplans/seating";

/** The wheelchair symbol (same drawing as on the canvas), in a 24-unit box. */
const WHEELCHAIR_PATHS = [
  "M18 19 19 12 13 13",
  "M5 8 8 5 13.5 8 11.14 11.5",
  "M4.24 14.5a5 5 0 0 0 6.88 6",
  "M13.76 17.5a5 5 0 0 0-6.88-6"
];
import { guestCountFor, naturalTableCompare, tableKey, type TableGuestMap } from "@/lib/floorplans/guests";

const LIB_FONTS = path.join(process.cwd(), "lib", "fonts");
const PDF_FONT_SOURCES = {
  body: path.join(LIB_FONTS, "OpenSans-Regular.ttf"),
  bodyBold: path.join(LIB_FONTS, "OpenSans-Bold.ttf"),
  title: path.join(LIB_FONTS, "Sora-SemiBold.ttf")
} as const;

let cachedFontBytes: { body: Uint8Array; bodyBold: Uint8Array; title: Uint8Array } | null = null;

async function loadFontBytes() {
  if (cachedFontBytes) return cachedFontBytes;
  const [body, bodyBold, title] = await Promise.all([
    readFile(PDF_FONT_SOURCES.body),
    readFile(PDF_FONT_SOURCES.bodyBold),
    readFile(PDF_FONT_SOURCES.title)
  ]);
  cachedFontBytes = { body, bodyBold, title };
  return cachedFontBytes;
}

/** Shrink font until the full string fits on one line; at min size, truncate with an ellipsis. */
function fitTextSingleLine(
  font: PDFFont,
  raw: string,
  maxWidth: number,
  maxSize: number,
  minSize: number
): { size: number; line: string } {
  const text = raw.replace(/\s+/g, " ").trim() || " ";
  let size = maxSize;
  while (size > minSize && font.widthOfTextAtSize(text, size) > maxWidth) {
    size -= 0.25;
  }
  let line = text;
  if (font.widthOfTextAtSize(line, size) > maxWidth) {
    const ell = "…";
    let low = 0;
    let high = line.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const candidate = line.slice(0, mid) + ell;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) low = mid;
      else high = mid - 1;
    }
    line = line.slice(0, low) + ell;
  }
  return { size, line };
}

async function embedLogoFromDataUrl(
  doc: PDFDocument,
  page: import("pdf-lib").PDFPage,
  logoDataUrl: string | undefined,
  options: { x: number; centerY: number; maxWidth: number; maxHeight: number; align: "left" | "right" }
) {
  const image = await embedRasterDataUrl(doc, logoDataUrl);
  if (!image) return;
  try {
    // Fit inside the box so square or tall logos don't run off the top of the page.
    const fit = Math.min(options.maxWidth / image.width, options.maxHeight / image.height);
    const width = image.width * fit;
    const height = image.height * fit;
    page.drawImage(image, {
      x: options.align === "left" ? options.x : options.x + options.maxWidth - width,
      y: options.centerY - height / 2,
      width,
      height
    });
  } catch {
    // Ignore invalid image payloads.
  }
}

export interface FloorplanRenderOptions {
  /** Guest list for the linked project; enables counts, occupancy colours and the guest list page. */
  tableGuests?: TableGuestMap | null;
  /** Venue room names, for door labels such as "To Atrium". */
  roomNames?: RoomNames | null;
  /** Which venue-map floor each room is on, for printing a page per floor. */
  roomFloors?: RoomFloors | null;
}

type Rgb = ReturnType<typeof rgb>;

const LOGO_MAX_HEIGHT = 60;
const LOGO_TOP_GAP = 8;

const FRAME_BORDER: Rgb = rgb(0.58, 0.64, 0.72);
const OUTLINE: Rgb = hexToRgb(OUTLINE_COLOR, "#8092a8");

/** Context rooms and their fixtures print washed out: most of the way to white. */
function fadeRgb(c: Rgb): Rgb {
  const k = 0.4;
  return rgb(1 - (1 - c.red) * k, 1 - (1 - c.green) * k, 1 - (1 - c.blue) * k);
}

/** Polygon through PDF-space points; pdf-lib's SVG path origin is y-flipped, so negate y. */
function drawPolygon(
  page: PDFPage,
  points: Array<{ x: number; y: number }>,
  style: { color?: Rgb; borderColor: Rgb; borderWidth: number }
) {
  const d = points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(3)} ${(-p.y).toFixed(3)}`).join(" ") + " Z";
  page.drawSvgPath(d, { x: 0, y: 0, ...style });
}

function parseFill(value: string | undefined, fallbackHex: string): Rgb | null {
  if (value === "none") return null;
  return hexToRgb(value, fallbackHex);
}

/** Centre text in a box; shrinks to fit `maxWidth`. Returns the size used. */
function drawCentered(
  page: PDFPage,
  font: PDFFont,
  text: string,
  cx: number,
  baselineY: number,
  maxWidth: number,
  maxSize: number,
  minSize: number,
  color: Rgb
): number {
  const fit = fitTextSingleLine(font, text, Math.max(8, maxWidth), maxSize, minSize);
  const w = font.widthOfTextAtSize(fit.line, fit.size);
  page.drawText(fit.line, { x: cx - w / 2, y: baselineY, size: fit.size, font, color });
  return fit.size;
}

function drawLegend(
  page: PDFPage,
  fonts: { body: PDFFont; bold: PDFFont },
  layout: ReturnType<typeof printLayout>,
  opts: {
    summary: string;
    /** Seats room by room, added after the totals when the line has room for it. */
    rooms?: string;
    occupancyKey: boolean;
    scaleBar: { points: number; label: string } | null;
    scaleNote: string | null;
  }
) {
  const left = layout.margin + 14;
  const right = layout.width - layout.margin - 14;
  const base = layout.margin + layout.footerH / 2 - 3;
  page.drawLine({
    start: { x: layout.margin, y: layout.margin + layout.footerH },
    end: { x: layout.width - layout.margin, y: layout.margin + layout.footerH },
    thickness: 0.6,
    color: FRAME_BORDER
  });
  const textColor = rgb(0.2, 0.26, 0.33);
  const statuses = opts.occupancyKey ? (Object.keys(OCCUPANCY_COLORS) as Array<keyof typeof OCCUPANCY_COLORS>) : [];
  const withRooms = opts.rooms ? `${opts.summary}  ·  ${opts.rooms}` : opts.summary;
  const summary = fonts.bold.widthOfTextAtSize(withRooms, 9.5) <= right - left ? withRooms : opts.summary;
  const summaryW = fonts.bold.widthOfTextAtSize(summary, 9.5);
  const keyW = statuses.reduce((w, status) => w + 13 + fonts.body.widthOfTextAtSize(OCCUPANCY_LABELS[status], 8.5) + 12, 0);
  const scaleW = scaleMarksWidth(fonts, opts.scaleBar, opts.scaleNote);
  // One line when everything fits; otherwise totals and key on top, the scale underneath on the right.
  const oneLine = summaryW + (keyW ? 22 + keyW : 0) + (scaleW ? 22 + scaleW : 0) <= right - left;
  const topBase = oneLine ? base : base + 6.5;
  const scaleBase = oneLine ? base : base - 7;

  page.drawText(summary, { x: left, y: topBase, size: 9.5, font: fonts.bold, color: textColor });
  let cursor = left + summaryW + 22;
  statuses.forEach((status) => {
    page.drawRectangle({
      x: cursor,
      y: topBase - 1.5,
      width: 9,
      height: 9,
      color: hexToRgb(OCCUPANCY_COLORS[status], "#cccccc"),
      borderColor: OUTLINE,
      borderWidth: 0.5
    });
    const label = OCCUPANCY_LABELS[status];
    page.drawText(label, { x: cursor + 13, y: topBase, size: 8.5, font: fonts.body, color: textColor });
    cursor += 13 + fonts.body.widthOfTextAtSize(label, 8.5) + 12;
  });

  drawScaleMarks(page, fonts, right, scaleBase, opts.scaleBar, opts.scaleNote);
}

function scaleMarksWidth(
  fonts: { body: PDFFont; bold: PDFFont },
  scaleBar: { points: number; label: string } | null,
  scaleNote: string | null
): number {
  let w = scaleNote ? fonts.bold.widthOfTextAtSize(scaleNote, 8.5) : 0;
  if (scaleBar) w += (scaleNote ? 14 : 0) + scaleBar.points + 8 + fonts.body.widthOfTextAtSize(scaleBar.label, 8.5);
  return w;
}

/** Scale bar and "1:N" note, right-aligned to `right` on baseline `base`. */
function drawScaleMarks(
  page: PDFPage,
  fonts: { body: PDFFont; bold: PDFFont },
  right: number,
  base: number,
  scaleBar: { points: number; label: string } | null,
  scaleNote: string | null
) {
  const textColor = rgb(0.2, 0.26, 0.33);
  let rightEdge = right;
  if (scaleNote) {
    const noteW = fonts.bold.widthOfTextAtSize(scaleNote, 8.5);
    page.drawText(scaleNote, { x: right - noteW, y: base, size: 8.5, font: fonts.bold, color: textColor });
    rightEdge = right - noteW - 14;
  }

  if (scaleBar) {
    const { points, label } = scaleBar;
    const labelW = fonts.body.widthOfTextAtSize(label, 8.5);
    const x1 = rightEdge - labelW - 8;
    const x0 = x1 - points;
    const y = base + 3;
    page.drawLine({ start: { x: x0, y }, end: { x: x1, y }, thickness: 1.2, color: textColor });
    page.drawLine({ start: { x: x0, y: y - 3.5 }, end: { x: x0, y: y + 3.5 }, thickness: 1, color: textColor });
    page.drawLine({ start: { x: x1, y: y - 3.5 }, end: { x: x1, y: y + 3.5 }, thickness: 1, color: textColor });
    page.drawText(label, { x: x1 + 6, y: base, size: 8.5, font: fonts.body, color: textColor });
  }
}

const SCALE_BAR_STEPS_M = [0.5, 1, 2, 5, 10, 20, 50, 100];

function pickScaleBar(unitsPerMetre: number, scale: number): { points: number; label: string } | null {
  const pointsPerMetre = unitsPerMetre * scale;
  if (!Number.isFinite(pointsPerMetre) || pointsPerMetre <= 0) return null;
  let chosen: number | null = null;
  for (const metres of SCALE_BAR_STEPS_M) {
    if (metres * pointsPerMetre <= 150) chosen = metres;
  }
  if (chosen == null) chosen = SCALE_BAR_STEPS_M[0];
  return { points: chosen * pointsPerMetre, label: `${chosen} m` };
}

function drawGuestListPages(
  pdf: PDFDocument,
  fonts: { body: PDFFont; bold: PDFFont; title: PDFFont },
  doc: FloorplanDocument,
  guests: TableGuestMap,
  seatsByTable: Map<string, number>
) {
  const [width, height] = pdfPageDimensions(doc.canvas.paperSize, doc.canvas.orientation);
  const margin = 40;
  const gutter = 22;
  const columns = width > 1000 ? 4 : width > 700 ? 3 : 2;
  const colW = (width - margin * 2 - gutter * (columns - 1)) / columns;
  const top = height - margin - 38;
  const bottom = margin;
  const lineH = 11.5;
  const headingSize = 10.5;
  const nameSize = 8.5;

  const keys = Object.keys(guests).sort(naturalTableCompare);
  const heading = `${doc.metadata.title || doc.themeSnapshot.eventName || "Floorplan"} — guest list`;
  const headingFont = titleFontFor([heading], fonts.title, fonts.bold);
  const title = fitTextToFont(heading, headingFont);

  let page: PDFPage | null = null;
  let column = 0;
  let y = top;

  const newPage = () => {
    page = pdf.addPage([width, height]);
    const fit = fitTextSingleLine(headingFont, title, width - margin * 2, 22, 11);
    page.drawText(fit.line, { x: margin, y: height - margin - 14, size: fit.size, font: headingFont, color: rgb(0.04, 0.18, 0.26) });
    page.drawLine({
      start: { x: margin, y: height - margin - 24 },
      end: { x: width - margin, y: height - margin - 24 },
      thickness: 0.8,
      color: FRAME_BORDER
    });
    column = 0;
    y = top;
  };
  const advance = () => {
    column += 1;
    if (column >= columns) newPage();
    else y = top;
  };
  newPage();

  for (const key of keys) {
    const info = guests[key];
    // Keep a heading with at least its first few guests.
    if (y - (lineH + 2 + Math.min(info.guests.length, 3) * lineH) < bottom) advance();
    const seats = seatsByTable.get(key);
    const headText = `Table ${key} · ${info.count}${seats != null ? `/${seats}` : ""}`;
    const x = margin + column * (colW + gutter);
    page!.drawText(headText, { x, y, size: headingSize, font: fonts.bold, color: rgb(0.04, 0.18, 0.26) });
    y -= lineH + 2;
    for (const guest of info.guests) {
      if (y < bottom) {
        advance();
        const cx = margin + column * (colW + gutter);
        page!.drawText(`Table ${key} (cont.)`, { x: cx, y, size: headingSize - 1, font: fonts.bold, color: rgb(0.4, 0.46, 0.54) });
        y -= lineH + 2;
      }
      const cx = margin + column * (colW + gutter);
      const name = fitTextSingleLine(fonts.body, guest.name || "—", colW, nameSize, 6.5);
      page!.drawText(name.line, { x: cx, y, size: nameSize, font: fonts.body, color: rgb(0.12, 0.16, 0.2) });
      if (guest.dietary) {
        const used = fonts.body.widthOfTextAtSize(name.line, name.size) + 5;
        const room = colW - used;
        if (room > 24) {
          const note = fitTextSingleLine(fonts.body, guest.dietary, room, 7, 5.5);
          page!.drawText(note.line, { x: cx + used, y: y + 0.4, size: note.size, font: fonts.body, color: rgb(0.7, 0.28, 0.2) });
        }
      }
      y -= lineH;
    }
    y -= 8;
  }
}

export async function renderFloorplanDocumentPdf(
  fullDoc: FloorplanDocument,
  renderOptions: FloorplanRenderOptions = {}
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const fontBytes = await loadFontBytes();
  const bodyFont = await pdf.embedFont(fontBytes.body, { subset: true });
  const bodyBold = await pdf.embedFont(fontBytes.bodyBold, { subset: true });
  // Keep `subset: true`: embedded whole, pdf-lib writes no width for Sora's ff/ffi/ffl ligatures and leaves a gap after them.
  const soraTitleFont = await pdf.embedFont(fontBytes.title, { subset: true });

  const print = resolvePrintOptions(fullDoc.print);
  const guests = renderOptions.tableGuests ?? null;
  const seatsByTable = new Map<string, number>();
  // A page per floor when asked for and the rooms are on two or more of them; otherwise one page.
  const pages = (print.pagePerFloor && renderOptions.roomFloors ? floorPages(fullDoc.objects, renderOptions.roomFloors, fullDoc.canvas.unitsPerMetre) : null) ?? [
    { floor: null, objects: fullDoc.objects }
  ];
  for (const part of pages) await drawPlanPage({ ...fullDoc, objects: part.objects }, part.floor);

  if (print.guestListPage && guests && Object.keys(guests).length) {
    drawGuestListPages(pdf, { body: bodyFont, bold: bodyBold, title: soraTitleFont }, fullDoc, guests, seatsByTable);
  }

  return pdf.save();

  async function drawPlanPage(docInput: FloorplanDocument, floor: string | null) {
    const layout = printLayout(docInput.canvas.paperSize, docInput.canvas.orientation, print.legend);
    const { width, height, margin, bodyTop } = layout;
    const page = pdf.addPage([width, height]);
    const logoXInset = 24;
    const logoGap = 16;
    const logoWidth = 86;
    const titleBandMaxW = Math.max(100, width - 2 * (logoXInset + logoWidth + logoGap));
    const headerH = layout.headerH;

    page.drawRectangle({ x: 0, y: height - headerH, width, height: headerH, color: rgb(1, 1, 1) });
    const titleRaw = docInput.metadata.title || docInput.themeSnapshot.eventName || "Floorplan";
    const titleFont = titleFontFor([titleRaw], soraTitleFont, bodyBold);
    const titleText = fitTextToFont(titleRaw, titleFont);
    const titleFit = fitTextSingleLine(titleFont, titleText, titleBandMaxW, 30, 12);
    /** Sora caps stand ~0.73em tall (accents a little more); keep a 12pt margin above them. */
    const titleBaselineY = height - 12 - titleFit.size * 0.76;
    const titleWidth = titleFont.widthOfTextAtSize(titleFit.line, titleFit.size);
    page.drawText(titleFit.line, {
      x: (width - titleWidth) / 2,
      y: titleBaselineY,
      size: titleFit.size,
      font: titleFont,
      color: rgb(0.04, 0.18, 0.26)
    });

    // A page per floor says which floor it is.
    const subtitleRaw = [(docInput.metadata.subtitle || docInput.themeSnapshot.eventSubtitle || "").trim(), floor ?? ""]
      .filter(Boolean)
      .join("  ·  ");
    let subtitleBaselineY = titleBaselineY - 10;
    if (subtitleRaw) {
      const subtitleFit = fitTextSingleLine(bodyFont, subtitleRaw, titleBandMaxW, 12, 7);
      subtitleBaselineY = titleBaselineY - titleFit.size * 0.85 - subtitleFit.size * 0.35;
      const subtitleWidth = bodyFont.widthOfTextAtSize(subtitleFit.line, subtitleFit.size);
      page.drawText(subtitleFit.line, {
        x: (width - subtitleWidth) / 2,
        y: Math.max(height - headerH + 8, subtitleBaselineY),
        size: subtitleFit.size,
        font: bodyFont,
        color: rgb(0.26, 0.33, 0.4)
      });
    }
    const titleCenterY =
      subtitleRaw && subtitleBaselineY < titleBaselineY
        ? (titleBaselineY + titleFit.size * 0.35 + subtitleBaselineY + 2) / 2
        : titleBaselineY - titleFit.size * 0.15;
    // Keep at least LOGO_TOP_GAP between the logo and the top of the page.
    const logoMaxHeight = Math.min(LOGO_MAX_HEIGHT, 2 * (height - LOGO_TOP_GAP - titleCenterY));
    await embedLogoFromDataUrl(pdf, page, docInput.themeSnapshot.clientLogoDataUrl, {
      x: logoXInset,
      centerY: titleCenterY,
      maxWidth: logoWidth,
      maxHeight: logoMaxHeight,
      align: "left"
    });
    await embedLogoFromDataUrl(pdf, page, docInput.themeSnapshot.venueLogoDataUrl, {
      x: width - logoXInset - logoWidth,
      centerY: titleCenterY,
      maxWidth: logoWidth,
      maxHeight: logoMaxHeight,
      align: "right"
    });

    page.drawRectangle({
      x: margin,
      y: margin,
      width: width - margin * 2,
      height: bodyTop - margin,
      borderWidth: 1.3,
      borderColor: FRAME_BORDER,
      color: rgb(0.99, 0.995, 1)
    });

    const unitsPerMetre = docInput.canvas.unitsPerMetre && docInput.canvas.unitsPerMetre > 0 ? docInput.canvas.unitsPerMetre : null;
    const wantedScale = fixedPointsPerUnit(print.fixedScale, unitsPerMetre);
    const fit = printFit(planPrintBounds(docInput.objects, unitsPerMetre), layout, wantedScale);
    const { scale, frame } = fit;
    const toX = (x: number) => layout.contentLeft + (x - frame.minX) * scale;
    const toY = (y: number) => layout.contentBottom + layout.contentHeight - (y - frame.minY) * scale;
    const strokeWidth = Math.max(0.7, Math.min(1.6, scale));
    const textColor = hexToRgb(docInput.themeSnapshot.textColor, "#1a2430");

    const contextRoomIds = new Set(docInput.objects.filter((o) => o.type === "room" && o.context).map((o) => o.id));
    // Doorways between rooms cut through the wall facing them too; labels say where doors lead.
    const links = doorLinks(docInput.objects, docInput.canvas.unitsPerMetre);
    const borrowed = borrowedOpenings(links);
    const openingLabels = planOpeningLabels(docInput.objects, links, renderOptions.roomNames);
    const partitionsOpen = openPartitions(links);
    const doorLabels: Array<() => void> = [];
    // Context rooms can reach past the print frame (it stops a few metres past the plan's own rooms):
    // nothing is drawn over the frame's border or the legend.
    const clipBottom = margin + layout.footerH;
    page.pushOperators(pushGraphicsState(), rectangle(margin, clipBottom, width - margin * 2, bodyTop - clipBottom), clip(), endPath());
    for (const item of docInput.objects) {
      const box = objectBox(item);
      const faded = item.type === "room" ? !!item.context : !!item.roomId && contextRoomIds.has(item.roomId);
      const tone = (c: Rgb) => (faded ? fadeRgb(c) : c);
      const cx = toX(box.cx);
      const cy = toY(box.cy);

      if (item.type === "table") {
        const seats = tableSeatCount(item);
        const key = tableKey(item.tableNumber);
        if (!seatsByTable.has(key)) seatsByTable.set(key, seats);
        const guestCount = guestCountFor(key, guests);

        const chair = chairMetrics(item);
        for (const off of seatOffsets(item)) {
          page.drawCircle({
            x: toX(item.x + off.x),
            y: toY(item.y + off.y),
            size: chair.radius * scale,
            color: rgb(0.83, 0.9, 0.95),
            borderWidth: Math.max(0.45, strokeWidth * 0.65),
            borderColor: rgb(0.5, 0.57, 0.66)
          });
        }

        const status: OccupancyStatus =
          print.colorByOccupancy && guestCount != null ? occupancyStatus(seats, guestCount) : "none";
        const fill = hexToRgb(
          item.fill ?? (status !== "none" ? OCCUPANCY_COLORS[status] : DEFAULT_FILLS.table),
          DEFAULT_FILLS.table
        );
        const style = { color: fill, borderColor: rgb(0.5, 0.57, 0.66), borderWidth: strokeWidth };
        if (tableShape(item) === "round") {
          page.drawCircle({ x: cx, y: cy, size: item.radius * scale, ...style });
        } else {
          const corners = [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1]
          ].map(([sx, sy]) => {
            const p = rotatePoint({ x: (sx * box.w) / 2, y: (sy * box.h) / 2 }, box.rotation);
            return { x: toX(box.cx + p.x), y: toY(box.cy + p.y) };
          });
          drawPolygon(page, corners, style);
        }

        const customLabel = item.label?.trim();
        let label = customLabel || `Table ${item.tableNumber}`;
        const showCount = print.guestCounts && guestCount != null;
        // The label stays level, so on a table turned on its side it runs along the depth (as on the canvas).
        const sideways = Math.abs(Math.sin((box.rotation * Math.PI) / 180)) > 0.7;
        const innerW = tableShape(item) === "round" ? box.w * scale : (sideways ? box.h : Math.min(box.w, box.h * 2.6)) * scale;
        const mainMax = Math.min(15, Math.max(8, innerW / 6.5));
        const maxLabelW = (innerW - 5) * 0.95;
        // At small print scales "Table 12" can't fit legibly; the number alone still can.
        if (!customLabel && bodyBold.widthOfTextAtSize(label, 6) > maxLabelW) label = item.tableNumber;
        if (showCount) {
          const sub = `${guestCount}/${seats}`;
          const mainSize = fitTextSingleLine(bodyBold, label, maxLabelW, mainMax, 4.5).size;
          const subSize = Math.max(5.5, mainSize * 0.78);
          const total = mainSize + subSize * 1.15;
          drawCentered(page, bodyBold, label, cx, cy + total / 2 - mainSize * 0.78, maxLabelW, mainMax, 4.5, textColor);
          drawCentered(page, bodyFont, sub, cx, cy + total / 2 - mainSize - subSize * 0.95, maxLabelW, subSize, 5, textColor);
        } else {
          drawCentered(page, bodyBold, label, cx, cy - mainMax * 0.35, maxLabelW, mainMax, 4.5, textColor);
        }
        continue;
      }

      if (item.type === "seating") {
        // All the chairs in one path, then all the backrests in another: thousands of seats stay quick.
        const back = Math.max(0.6, item.chairDepth * 0.22);
        // A rectangle in a chair's own frame (centred on the chair, turned by its angle), placed on the page.
        const quad = (seat: { x: number; y: number; angle: number }, x0: number, y0: number, x1: number, y1: number) =>
          [
            [x0, y0],
            [x1, y0],
            [x1, y1],
            [x0, y1]
          ]
            .map(([x, y], i) => {
              const t = rotatePoint({ x, y }, seat.angle);
              const p = rotatePoint({ x: seat.x + t.x, y: seat.y + t.y }, box.rotation);
              return `${i === 0 ? "M" : "L"} ${toX(box.cx + p.x).toFixed(2)} ${(-toY(box.cy + p.y)).toFixed(2)}`;
            })
            .join(" ") + " Z";
        const seats: string[] = [];
        const backs: string[] = [];
        const hw = item.chairWidth / 2;
        const hd = item.chairDepth / 2;
        for (const seat of seatingSeats(item)) {
          seats.push(quad(seat, -hw, -hd, hw, hd));
          backs.push(quad(seat, -hw, hd - back, hw, hd));
        }
        if (seats.length) {
          page.drawSvgPath(seats.join(" "), {
            x: 0,
            y: 0,
            color: rgb(0.83, 0.9, 0.95),
            borderColor: rgb(0.5, 0.57, 0.66),
            borderWidth: Math.max(0.3, strokeWidth * 0.5)
          });
          page.drawSvgPath(backs.join(" "), { x: 0, y: 0, color: rgb(0.5, 0.57, 0.66) });
        }
        // Wheelchair spaces: a blue square with the symbol, kept upright.
        const wheelchair = seatingPositions(item).filter((p) => p.state === "wheelchair");
        if (wheelchair.length) {
          page.drawSvgPath(
            wheelchair
              .map((seat) => quad(seat, -hw, -hd, hw, hd))
              .join(" "),
            { x: 0, y: 0, color: rgb(0.11, 0.37, 0.66) }
          );
          const size = Math.min(item.chairWidth, item.chairDepth) * 0.85 * scale;
          const white = rgb(1, 1, 1);
          for (const seat of wheelchair) {
            const c = rotatePoint({ x: seat.x, y: seat.y }, box.rotation);
            const px = toX(box.cx + c.x) - size / 2;
            const py = toY(box.cy + c.y) + size / 2;
            const k = size / 24;
            for (const d of WHEELCHAIR_PATHS) {
              page.drawSvgPath(d, { x: px, y: py, scale: k, borderColor: white, borderWidth: 2.2 * k });
            }
            page.drawCircle({ x: px + 16 * k, y: py - 4 * k, size: 1.4 * k, color: white });
          }
        }
        const name = item.name?.trim();
        const band = seatingNameBand(item);
        if (name && band) {
          const at = rotatePoint({ x: 0, y: box.h / 2 + band / 2 }, box.rotation);
          const sideways = Math.abs(Math.sin((box.rotation * Math.PI) / 180)) > 0.7;
          const usable = (sideways ? box.h : box.w) * scale;
          const maxSize = Math.max(6, Math.min(14, band * scale * 0.75));
          const size = fitTextSingleLine(bodyBold, name, usable, maxSize, 4.5).size;
          drawCentered(page, bodyBold, name, toX(box.cx + at.x), toY(box.cy + at.y) - size * 0.35, usable, maxSize, 4.5, textColor);
        }
        continue;
      }

      if (item.type === "room") {
        // Walls as a thick outline over a faint floor tint; the name sits inside the top-left corner.
        const wall = Math.max(1.2, (unitsPerMetre ?? DEFAULT_UNITS_PER_METRE) * 0.12 * scale);
        const wallColor = tone(rgb(0.36, 0.42, 0.49));
        const exitColor = tone(rgb(0.12, 0.54, 0.3));
        const pts = roomWorldPoints(item).map((p) => ({ x: toX(p.x), y: toY(p.y) }));
        // Floor, then the walls as runs between the doors and windows.
        drawPolygon(page, pts, { color: tone(rgb(0.965, 0.97, 0.98)), borderColor: wallColor, borderWidth: 0 });
        const walls = roomWalls(item);
        // pdf-lib draws SVG paths with y flipped about the origin, so plan points go to (x, -y) on the page.
        const toSvg = (q: { x: number; y: number }) => ({ x: toX(q.x), y: -toY(q.y) });
        // Open partitions: the floor carries on across the wall gap.
        for (const o of item.openings ?? []) {
          const strip = partitionsOpen.get(linkKey(item.id, o.id))?.strip;
          if (strip) {
            const floor = tone(rgb(0.965, 0.97, 0.98));
            drawPolygon(page, strip.map((q) => ({ x: toX(q.x), y: toY(q.y) })), { color: floor, borderColor: floor, borderWidth: 0 });
          }
        }
        const drawn = withBorrowedOpenings(item, borrowed, partitionsOpen);
        page.drawSvgPath(wallRunsPath(drawn, walls, toSvg), { x: 0, y: 0, borderColor: wallColor, borderWidth: wall });
        // Open partitions: the walls either side of the gap carry on across it.
        for (const o of item.openings ?? []) {
          const strip = partitionsOpen.get(linkKey(item.id, o.id))?.strip;
          if (!strip) continue;
          for (const [p, q] of [
            [strip[0], strip[3]],
            [strip[1], strip[2]]
          ]) {
            page.drawSvgPath(`M ${toSvg(p).x} ${toSvg(p).y} L ${toSvg(q).x} ${toSvg(q).y}`, { x: 0, y: 0, borderColor: wallColor, borderWidth: wall });
          }
        }
        for (const g of roomOpenings(drawn, walls)) {
          const color = g.opening.exit ? exitColor : wallColor;
          const n = { x: g.wall.nx, y: g.wall.ny };
          const half = wall / 2 / scale;
          for (const q of [g.start, g.end]) {
            page.drawLine({
              start: { x: toX(q.x - n.x * half), y: toY(q.y - n.y * half) },
              end: { x: toX(q.x + n.x * half), y: toY(q.y + n.y * half) },
              thickness: Math.max(0.5, wall * 0.35),
              color
            });
          }
          if (g.opening.kind === "partition" && !partitionsOpen.has(linkKey(item.id, g.opening.id))) {
            // Closed partition: a dashed run of wall.
            page.drawLine({
              start: { x: toX(g.start.x), y: toY(g.start.y) },
              end: { x: toX(g.end.x), y: toY(g.end.y) },
              thickness: wall,
              color: wallColor,
              opacity: 0.8,
              dashArray: [wall * 1.2, wall * 0.8]
            });
          }
          if (g.opening.kind === "window") {
            drawPolygon(
              page,
              [
                { x: g.start.x - n.x * half, y: g.start.y - n.y * half },
                { x: g.end.x - n.x * half, y: g.end.y - n.y * half },
                { x: g.end.x + n.x * half, y: g.end.y + n.y * half },
                { x: g.start.x + n.x * half, y: g.start.y + n.y * half }
              ].map((q) => ({ x: toX(q.x), y: toY(q.y) })),
              { color: rgb(1, 1, 1), borderColor: wallColor, borderWidth: Math.max(0.3, wall * 0.15) }
            );
            page.drawLine({
              start: { x: toX(g.start.x), y: toY(g.start.y) },
              end: { x: toX(g.end.x), y: toY(g.end.y) },
              thickness: Math.max(0.3, wall * 0.15),
              color: wallColor
            });
          }
          for (const leaf of g.leaves) {
            // toX/toY flip the page vertically, and the (x, -y) for pdf-lib flips it back: net, no mirror.
            page.drawSvgPath(doorLeafPath(leaf, toSvg, scale), { x: 0, y: 0, borderColor: color, borderWidth: Math.max(0.4, wall * 0.25) });
          }
          const label = isBorrowedOpening(g.opening) ? "" : (openingLabels.get(linkKey(item.id, g.opening.id)) ?? "");
          if (label) {
            const away = (wall + 8) / scale + outsideReach(g);
            const p = { x: toX(g.centre.x - n.x * away), y: toY(g.centre.y - n.y * away) };
            const size = 7;
            const w = bodyBold.widthOfTextAtSize(label, size);
            // Drawn last, so a room next door (whose floor is drawn later) doesn't cover it.
            doorLabels.push(() => page.drawText(label, { x: p.x - w / 2, y: p.y - size * 0.35, size, font: bodyBold, color }));
          }
        }
        const name = item.hideName ? "" : item.name?.trim();
        if (name) {
          const b = objectBodyBounds(item);
          // A moved name is to scale, as on the canvas, so it fits the gap it was put in (6 pt at the least).
          // One in the corner is as big as the room's width allows.
          const toScale = MOVED_NAME_SIZE_M * (unitsPerMetre ?? DEFAULT_UNITS_PER_METRE) * scale;
          const biggest = item.nameAt ? Math.max(6, Math.min(14, toScale)) : 11;
          const fitted = fitTextSingleLine(bodyBold, name, Math.max(20, (b.maxX - b.minX) * scale - 12), biggest, 6);
          const size = fitted.size;
          // Moved on the plan: centred on its spot, but kept inside the walls (print text is bigger next to
          // the room than on screen). Otherwise inside the top-left corner.
          const w = bodyBold.widthOfTextAtSize(fitted.line, size);
          const within = (v: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v)));
          const pad = wall / 2 + 3;
          const at = item.nameAt
            ? {
                x: within(toX(item.x + item.nameAt.x), toX(b.minX) + pad + w / 2, toX(b.maxX) - pad - w / 2) - w / 2,
                y: within(toY(item.y + item.nameAt.y), toY(b.maxY) + pad + size / 2, toY(b.minY) - pad - size / 2) - size * 0.35
              }
            : { x: toX(b.minX) + wall / 2 + 5, y: toY(b.minY) - wall / 2 - 4 - size };
          page.drawText(fitted.line, { ...at, size, font: bodyBold, color: wallColor });
        }
        continue;
      }

      if (item.type === "rect" && item.keepClear) {
        // Keep-clear zone: pale hatching inside a dashed edge.
        const zone = rgb(0.76, 0.25, 0.05);
        const local = (lx: number, ly: number) => {
          const p = rotatePoint({ x: lx, y: ly }, box.rotation);
          return { x: toX(box.cx + p.x), y: toY(box.cy + p.y) };
        };
        const corners = [
          local(-box.w / 2, -box.h / 2),
          local(box.w / 2, -box.h / 2),
          local(box.w / 2, box.h / 2),
          local(-box.w / 2, box.h / 2)
        ];
        drawPolygon(page, corners, { color: rgb(0.99, 0.94, 0.92), borderColor: zone, borderWidth: 0 });
        // Hatching: 45° lines across the zone, clipped to it by working in the zone's own frame.
        const step = Math.max(6 / scale, Math.min(box.w, box.h) / 12);
        for (let t = -box.h; t < box.w; t += step) {
          const x0 = -box.w / 2 + Math.max(0, t);
          const y0 = box.h / 2 - Math.max(0, -t);
          const len = Math.min(box.w / 2 - x0, y0 + box.h / 2);
          if (len <= 0) continue;
          page.drawLine({ start: local(x0, y0), end: local(x0 + len, y0 - len), thickness: 0.4, color: zone, opacity: 0.45 });
        }
        const d = corners.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(3)} ${(-p.y).toFixed(3)}`).join(" ") + " Z";
        page.drawSvgPath(d, { x: 0, y: 0, borderColor: zone, borderWidth: Math.max(0.6, strokeWidth), borderDashArray: [3, 2] });
        const label = item.label?.trim();
        if (label) {
          const sideways = Math.abs(Math.sin((box.rotation * Math.PI) / 180)) > 0.7;
          const usable = (sideways ? box.h : box.w) * scale;
          const tall = (sideways ? box.w : box.h) * scale;
          const maxSize = Math.max(7, Math.min(14, tall * 0.35));
          const size = fitTextSingleLine(bodyBold, label, usable - 6, maxSize, 5).size;
          drawCentered(page, bodyBold, label, cx, cy - size * 0.35, usable - 6, maxSize, 5, zone);
        }
        continue;
      }

      if (item.type === "rect" || item.type === "circle") {
        const fill = parseFill(item.fill, item.type === "rect" ? DEFAULT_FILLS.rect : DEFAULT_FILLS.circle);
        const style = { ...(fill ? { color: tone(fill) } : {}), borderColor: tone(rgb(0.5, 0.57, 0.66)), borderWidth: strokeWidth };
        if (item.type === "circle") {
          page.drawCircle({ x: cx, y: cy, size: item.radius * scale, ...style, ...(fill ? {} : { color: undefined }) });
        } else {
          const corners = [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1]
          ].map(([sx, sy]) => {
            const p = rotatePoint({ x: (sx * box.w) / 2, y: (sy * box.h) / 2 }, box.rotation);
            return { x: toX(box.cx + p.x), y: toY(box.cy + p.y) };
          });
          drawPolygon(page, corners, style);
        }
        const label = item.label?.trim();
        if (label) {
          const sideways = Math.abs(Math.sin((box.rotation * Math.PI) / 180)) > 0.7;
          const usable = (sideways ? box.h : box.w) * scale;
          const tall = (sideways ? box.w : box.h) * scale;
          const maxSize = Math.max(7, Math.min(16, tall * 0.4));
          const size = fitTextSingleLine(bodyBold, label, usable - 6, maxSize, 5).size;
          drawCentered(page, bodyBold, label, cx, cy - size * 0.35, usable - 6, maxSize, 5, tone(textColor));
        }
        continue;
      }

      // Text: rotates about the centre of its box.
      const size = Math.max(4, Math.min(120, item.fontSize * scale));
      const font = item.bold ? bodyBold : bodyFont;
      const color = hexToRgb(item.color, TEXT_DEFAULT_COLOR);
      const lines = (item.text || "").split("\n");
      const { w, h } = estimateTextSize(item);
      lines.forEach((line, index) => {
        if (!line) return;
        const local = rotatePoint({ x: -w / 2, y: -h / 2 + index * item.fontSize * 1.25 + item.fontSize * 0.98 }, box.rotation);
        page.drawText(line, {
          x: toX(box.cx + local.x),
          y: toY(box.cy + local.y),
          size,
          font,
          color,
          rotate: degrees(-box.rotation)
        });
      });
    }

    for (const draw of doorLabels) draw();
    page.pushOperators(popGraphicsState());

    let scaleNote: string | null = null;
    if (unitsPerMetre && (print.scaleBar || print.fixedScale)) {
      if (wantedScale != null && fit.fits) scaleNote = `1:${print.fixedScale}`;
      else {
        const approx = Math.round(ratioForScale(scale, unitsPerMetre) / 5) * 5 || 1;
        scaleNote = wantedScale != null ? `approx. 1:${approx} (too big for 1:${print.fixedScale})` : `approx. 1:${approx}`;
      }
    }
    const scaleBar = print.scaleBar && unitsPerMetre ? pickScaleBar(unitsPerMetre, scale) : null;

    if (print.legend) {
      const totals = planTotals(docInput.objects, guests);
      const parts: string[] = [];
      if (totals.tables || !totals.blocks) {
        parts.push(`${totals.tables} table${totals.tables === 1 ? "" : "s"}`, `${totals.seats} seat${totals.seats === 1 ? "" : "s"}`);
      }
      if (totals.blocks) parts.push(`${totals.theatreSeats} theatre seat${totals.theatreSeats === 1 ? "" : "s"}`);
      if (totals.wheelchairSpaces) {
        parts.push(`${totals.wheelchairSpaces} wheelchair space${totals.wheelchairSpaces === 1 ? "" : "s"}`);
      }
      if (totals.guests != null) parts.push(`${totals.guests} guest${totals.guests === 1 ? "" : "s"}`);
      const spaces = roomSpaces(docInput.objects, docInput.canvas.unitsPerMetre);
      const rooms =
        spaces.length > 1 && spaces.some((sp) => sp.seats)
          ? spaces
              .filter((sp) => sp.seats)
              .map((sp) => `${sp.name}: ${sp.seats}`)
              .join(", ")
          : undefined;
      drawLegend(page, { body: bodyFont, bold: bodyBold }, layout, {
        summary: parts.join("  ·  "),
        rooms,
        occupancyKey: print.colorByOccupancy && guests != null,
        scaleBar,
        scaleNote
      });
    } else if (scaleBar || scaleNote) {
      // No footer band: sit the scale in the frame's bottom padding, bottom-right.
      drawScaleMarks(page, { body: bodyFont, bold: bodyBold }, width - margin - 14, margin + 8, scaleBar, scaleNote);
    }
  }
}
