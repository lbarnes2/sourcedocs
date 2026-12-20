import { readFile } from "node:fs/promises";
import { embedRasterBytes } from "@/lib/pdf/imageFormat";
import path from "node:path";
import {
  CornerDownLeft,
  CornerDownRight,
  CornerLeftDown,
  CornerLeftUp,
  CornerRightDown,
  CornerRightUp,
  CornerUpLeft,
  CornerUpRight,
  MoveDown,
  MoveDownLeft,
  MoveDownRight,
  MoveLeft,
  MoveRight,
  MoveUp,
  MoveUpLeft,
  MoveUpRight,
  Redo2
} from "lucide";
import {
  LineCapStyle,
  PDFDocument,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  concatTransformationMatrix,
  popGraphicsState,
  pushGraphicsState,
  radians,
  rgb
} from "pdf-lib";
import { type PosterMargins, posterClearBox, posterFitsSign } from "@/lib/displayBackgrounds/margins";
import fontkit from "@pdf-lib/fontkit";
import { dropUndrawableEmoji, fitTextToFont, textWidth, titleFontFor } from "@/lib/pdf/fontText";
import { pdfPageDimensions } from "@/lib/paperSizes";
import { hexToRgb } from "@/lib/pdf/color";
import { lucideIconPathDs, type LucideIconNode } from "@/lib/pdf/lucideIconPath";
import type {
  PaperOrientation,
  PaperSize,
  SignageArrowDirection,
  SignageDualEventArrangement,
  SignageThemeColors
} from "@/types";

export interface SignagePageInput {
  paperSize: PaperSize;
  orientation: PaperOrientation;
  arrow: SignageArrowDirection;
  eventName: string;
  /** Second event title when `secondaryArrow` is active (split sign). */
  secondaryEventName?: string;
  /**
   * Second arrow column. When set and not `"none"`, PDF uses a dual layout; each event can have its own venue lines
   * (`venueLine` / `subVenueLine` / `dateLine` vs `secondaryVenueLine` / …), with omission falling back to the primary lines.
   */
  secondaryArrow?: SignageArrowDirection;
  /**
   * When dual-event mode is active: `sideBySide` (columns, arrows under each title) or `stacked`
   * (portrait: divider between sections, arrows below each title; landscape: arrow beside each block).
   */
  dualEventArrangement?: SignageDualEventArrangement;
  /** Shown below the event name (Open Sans Bold); optional. */
  venueLine?: string;
  /** Optional line under the venue (Open Sans Regular, same size as venue). */
  subVenueLine?: string;
  /** Shown below venue / sub-venue (Open Sans Regular); optional. */
  dateLine?: string;
  /** Event 2 venue lines (dual signs); API usually fills from slot/pack/ad-hoc with fallback to event 1 lines. */
  secondaryVenueLine?: string;
  secondarySubVenueLine?: string;
  secondaryDateLine?: string;
  /**
   * Fixed free-text message from the venue profile slot (single-event signs only), drawn in Open Sans Bold
   * in the primary colour below the venue / date lines and above the arrow. Line breaks are kept.
   */
  messageLine?: string;
  theme: SignageThemeColors;
}

export function mmToPt(mm: number): number {
  return (mm * 72) / 25.4;
}

export const INNER_BORDER_INSET = mmToPt(2.5);

/** Greedy word wrap to maxWidth; long words split by character (reported through `onWordSplit`). */
export function breakSignageTitleIntoLines(
  text: string,
  measure: (t: string) => number,
  maxWidth: number,
  onWordSplit?: () => void
): string[] {
  const raw = text.replace(/\t|\u0085|\u2028|\u2029/g, "    ").trim();
  if (!raw) return [""];
  const words = raw.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";

  for (const word of words) {
    const trial = line ? `${line} ${word}` : word;
    if (measure(trial) <= maxWidth) {
      line = trial;
      continue;
    }
    if (line) lines.push(line);
    if (measure(word) <= maxWidth) {
      line = word;
    } else {
      onWordSplit?.();
      let wchunk = "";
      for (const ch of word) {
        const t = wchunk + ch;
        if (measure(t) <= maxWidth) {
          wchunk = t;
        } else {
          if (wchunk) lines.push(wchunk);
          wchunk = ch;
        }
      }
      line = wchunk;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

/** Like `breakSignageTitleIntoLines`, but keeps the author's explicit line breaks (blank lines dropped). */
export function breakMultilineText(
  text: string,
  measure: (t: string) => number,
  maxWidth: number,
  onWordSplit?: () => void
): string[] {
  return text
    .split(/\r?\n/)
    .map((para) => para.trim())
    .filter(Boolean)
    .flatMap((para) => breakSignageTitleIntoLines(para, measure, maxWidth, onWordSplit));
}

/**
 * How much word splitting one layout attempt may use. Size searches try "none" first, so a sign only ever
 * breaks a word when no size fits it whole: venue/date lines have minimum sizes, so a long word there may
 * still need "meta"; "any" is the last resort for a title word too long for the sign at any size.
 * A title with the author's own line breaks first tries "typed": no split words, and no other line breaks.
 */
type WordSplitAllowance = "typed" | "none" | "meta" | "any";

/** Below this a title isn't worth shrinking further just to keep the author's lines whole; they wrap instead. */
const MIN_TYPED_LINES_TITLE_SIZE = 24;

export function hasLineBreak(title: string): boolean {
  return title.trim().includes("\n");
}

/** Wrappers for one layout attempt that note whether any title or venue/date/message word had to be split. */
function signageWrapper() {
  let titleSplit = false;
  let metaSplit = false;
  let typedLineWrapped = false;
  return {
    title: (text: string, measure: (t: string) => number, maxWidth: number) => {
      const lines = breakMultilineText(text, measure, maxWidth, () => (titleSplit = true));
      const typed = text.split("\n").filter((line) => line.trim()).length;
      if (typed > 1 && lines.length > typed) typedLineWrapped = true;
      return lines;
    },
    meta: (text: string, measure: (t: string) => number, maxWidth: number) =>
      breakSignageTitleIntoLines(text, measure, maxWidth, () => (metaSplit = true)),
    metaMultiline: (text: string, measure: (t: string) => number, maxWidth: number) =>
      breakMultilineText(text, measure, maxWidth, () => (metaSplit = true)),
    /** True when the lines wrapped so far split more words than `allow` permits. */
    exceeds: (allow: WordSplitAllowance) =>
      (titleSplit && allow !== "any") ||
      (metaSplit && (allow === "none" || allow === "typed")) ||
      (typedLineWrapped && allow === "typed")
  };
}

/** Title sizes to try, largest first: preferred down in 1pt steps to 12pt, then 11pt down to 8pt. */
function titleSizeCandidates(preferred: number): number[] {
  const sizes: number[] = [];
  for (let s = preferred; s > 12; s -= 1) sizes.push(s);
  for (let s = 12; s >= 8; s -= 1) sizes.push(s);
  return sizes;
}

/**
 * A tall logo, venue/date lines and an arrow can overflow a page (a short landscape one above all) however
 * small the title gets, because the arrow and venue/date sizes have fixed floors. Each step shrinks the arrow,
 * the venue/date sizes and the vertical gaps a little more. After the first ("compact"), venue/date stay at
 * that step's size instead of growing with the title, so a bigger title costs less extra height.
 */
const COMPACT_STEPS = [
  { arrow: 1, venueMin: 20, dateMin: 16, gap: 1, compact: false },
  { arrow: 0.85, venueMin: 18, dateMin: 15, gap: 0.8, compact: true },
  { arrow: 0.72, venueMin: 16, dateMin: 13, gap: 0.65, compact: true },
  { arrow: 0.6, venueMin: 14, dateMin: 12, gap: 0.5, compact: true }
];
type CompactStep = (typeof COMPACT_STEPS)[number];

/** Venue and date sizes that go with a title size at one compacting step. */
function metaSizesForTitle(titleSize: number, step: CompactStep): { venueSize: number; dateSize: number } {
  if (step.compact) return { venueSize: step.venueMin, dateSize: step.dateMin };
  return {
    venueSize: Math.min(40, Math.max(step.venueMin, Math.round(titleSize * 0.52))),
    dateSize: Math.min(28, Math.max(step.dateMin, Math.round(titleSize * 0.38)))
  };
}

/**
 * Largest title that lays out, compacting the rest of the sign a step at a time when it has to. With venue or
 * date lines, every step but the last keeps the title clearly larger than them, so a sign compacts before its
 * title turns tiny; and it compacts as far as it can before any word is split.
 */
function fitSignageCompacting(
  preferred: number,
  hasMeta: boolean,
  hasTypedBreaks: boolean,
  tryAt: (titleSize: number, allow: WordSplitAllowance, step: CompactStep) => SignageLayout | null
): SignageLayout | null {
  const minTitleToVenueRatio = 1.3;
  const sizes = titleSizeCandidates(preferred);
  const lastStep = COMPACT_STEPS[COMPACT_STEPS.length - 1];
  for (const allow of ["typed", "none", "meta", "any"] as const) {
    if (allow === "typed" && !hasTypedBreaks) continue;
    for (const step of COMPACT_STEPS) {
      for (const s of sizes) {
        if (allow === "typed" && s < MIN_TYPED_LINES_TITLE_SIZE) break;
        if (hasMeta && step !== lastStep && s < metaSizesForTitle(s, step).venueSize * minTitleToVenueRatio) break;
        const layout = tryAt(s, allow, step);
        if (layout) return layout;
      }
    }
  }
  return null;
}

const LIB_FONTS = path.join(process.cwd(), "lib", "fonts");
const PDF_FONT_SOURCES = {
  title: path.join(LIB_FONTS, "Sora-SemiBold.ttf"),
  body: path.join(LIB_FONTS, "OpenSans-Regular.ttf"),
  bodyBold: path.join(LIB_FONTS, "OpenSans-Bold.ttf")
} as const;

type PdfFontBytesCache = {
  title: Uint8Array;
  body: Uint8Array;
  bodyBold: Uint8Array;
};

let cachedPdfFontBytes: PdfFontBytesCache | null = null;

async function loadSignageFontBytes(): Promise<PdfFontBytesCache> {
  if (cachedPdfFontBytes) return cachedPdfFontBytes;
  const [title, body, bodyBold] = await Promise.all([
    readFile(PDF_FONT_SOURCES.title),
    readFile(PDF_FONT_SOURCES.body),
    readFile(PDF_FONT_SOURCES.bodyBold)
  ]);
  cachedPdfFontBytes = { title, body, bodyBold };
  return cachedPdfFontBytes;
}

export type SignagePdfFonts = {
  doc: PDFDocument;
  title: PDFFont;
  body: PDFFont;
  bodyBold: PDFFont;
};

export async function createDocWithFonts(): Promise<SignagePdfFonts> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const bytes = await loadSignageFontBytes();
  // Fonts carry only the letters used, which keeps a one-page sign small.
  // Keep `subset: true`: embedded whole, pdf-lib writes no width for Sora's ff/ffi/ffl ligatures and leaves a gap after them.
  const [title, body, bodyBold] = await Promise.all([
    doc.embedFont(bytes.title, { subset: true }),
    doc.embedFont(bytes.body, { subset: true }),
    doc.embedFont(bytes.bodyBold, { subset: true })
  ]);
  return { doc, title, body, bodyBold };
}

export function signagePageDimensions(paperSize: PaperSize, orientation: PaperOrientation): [number, number] {
  return pdfPageDimensions(paperSize, orientation);
}

/** An Empty Belly poster for signs, as given to the renderers. */
export type SignPosterInput = { bytes: Uint8Array; margins: PosterMargins };

/** A sign's drawing area: the whole page inside a coloured border, or a poster's clear area. */
export type SignArea = {
  /** Size of the area; everything drawn until `finish` is placed relative to its bottom-left corner. */
  width: number;
  height: number;
  /** Margin to the area's edge, where the coloured border goes when there's no poster. */
  margin: number;
  onPoster: boolean;
  finish: () => void;
};

/**
 * Starts a sign page. Without a poster (or on paper a poster doesn't suit) the page is white and the sign is laid
 * out across it as before; with one, the poster fills the page and the sign is laid out in its clear area, as
 * if that were the page.
 */
export function beginSignPage(
  page: PDFPage,
  paperSize: PaperSize,
  orientation: PaperOrientation,
  poster: { image: PDFImage; margins: PosterMargins } | null
): SignArea {
  const { width, height } = page.getSize();
  if (!poster || !posterFitsSign(paperSize, orientation)) {
    page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(1, 1, 1) });
    return { width, height, margin: mmToPt(14), onPoster: false, finish: () => {} };
  }
  page.drawImage(poster.image, { x: 0, y: 0, width, height });
  const clear = posterClearBox(poster.margins, width, height);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, clear.x, clear.y));
  return {
    width: clear.width,
    height: clear.height,
    margin: 0,
    onPoster: true,
    finish: () => page.pushOperators(popGraphicsState())
  };
}

/** Embeds a poster once for a whole document; null when there's none or it can't be read. */
export async function embedSignPoster(
  doc: PDFDocument,
  poster: SignPosterInput | null | undefined
): Promise<{ image: PDFImage; margins: PosterMargins } | null> {
  if (!poster) return null;
  const image = await embedRasterBytes(doc, poster.bytes);
  return image ? { image, margins: poster.margins } : null;
}

export function drawSignageBorder(
  page: PDFPage,
  options: {
    x: number;
    y: number;
    width: number;
    height: number;
    primary: ReturnType<typeof rgb>;
    accent: ReturnType<typeof rgb>;
  }
): void {
  const { x, y, width, height, primary, accent } = options;
  page.drawRectangle({
    x,
    y,
    width,
    height,
    borderColor: primary,
    borderWidth: 1.8
  });
  page.drawRectangle({
    x: x + INNER_BORDER_INSET,
    y: y + INNER_BORDER_INSET,
    width: width - 2 * INNER_BORDER_INSET,
    height: height - 2 * INNER_BORDER_INSET,
    borderColor: accent,
    borderWidth: 1.2
  });
}

/** Lucide icons use a 24×24 viewBox; default stroke width is 2. */
const LUCIDE_VIEWBOX = 24;
const LUCIDE_STROKE = 2;

function lucideForSignageArrow(
  direction: SignageArrowDirection
): { node: LucideIconNode; extraRotationRad: number } | null {
  switch (direction) {
    case "none":
      return null;
    case "up":
      return { node: MoveUp as LucideIconNode, extraRotationRad: 0 };
    case "down":
      return { node: MoveDown as LucideIconNode, extraRotationRad: 0 };
    case "left":
      return { node: MoveLeft as LucideIconNode, extraRotationRad: 0 };
    case "right":
      return { node: MoveRight as LucideIconNode, extraRotationRad: 0 };
    case "upLeft":
      return { node: MoveUpLeft as LucideIconNode, extraRotationRad: 0 };
    case "upRight":
      return { node: MoveUpRight as LucideIconNode, extraRotationRad: 0 };
    case "downLeft":
      return { node: MoveDownLeft as LucideIconNode, extraRotationRad: 0 };
    case "downRight":
      return { node: MoveDownRight as LucideIconNode, extraRotationRad: 0 };
    case "cornerUpLeft":
      return { node: CornerUpLeft as LucideIconNode, extraRotationRad: 0 };
    case "cornerUpRight":
      return { node: CornerUpRight as LucideIconNode, extraRotationRad: 0 };
    case "cornerRightUp":
      return { node: CornerRightUp as LucideIconNode, extraRotationRad: 0 };
    case "cornerRightDown":
      return { node: CornerRightDown as LucideIconNode, extraRotationRad: 0 };
    case "cornerDownRight":
      return { node: CornerDownRight as LucideIconNode, extraRotationRad: 0 };
    case "cornerDownLeft":
      return { node: CornerDownLeft as LucideIconNode, extraRotationRad: 0 };
    case "cornerLeftDown":
      return { node: CornerLeftDown as LucideIconNode, extraRotationRad: 0 };
    case "cornerLeftUp":
      return { node: CornerLeftUp as LucideIconNode, extraRotationRad: 0 };
    case "turnAround":
      return { node: Redo2 as LucideIconNode, extraRotationRad: -Math.PI / 2 };
    default:
      return null;
  }
}

/**
 * pdf-lib `drawSvgPath` applies translate → rotate → scale(s,-s). Rotation is around the origin
 * before translate, so we adjust (x,y) so the Lucide viewBox centre (12,12) lands at (cx, cy).
 */
function svgPathTranslateForCenteredLucideIcon(
  cx: number,
  cy: number,
  scale: number,
  rotationRad: number
): { x: number; y: number } {
  const px = 12 * scale;
  const py = -12 * scale;
  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  const rx = cos * px - sin * py;
  const ry = sin * px + cos * py;
  return { x: cx - rx, y: cy - ry };
}

/** Stroke-only Lucide icon, centred on (cx, cy) in PDF coordinates. */
export function drawSignageLucideArrow(
  page: PDFPage,
  cx: number,
  cy: number,
  sizePt: number,
  direction: SignageArrowDirection,
  strokeColor: ReturnType<typeof rgb>
): void {
  const spec = lucideForSignageArrow(direction);
  if (!spec) return;

  const segments = lucideIconPathDs(spec.node);
  const scale = sizePt / LUCIDE_VIEWBOX;
  const rot = spec.extraRotationRad;
  const { x, y } = svgPathTranslateForCenteredLucideIcon(cx, cy, scale, rot);

  const strokeOpts = {
    x,
    y,
    scale,
    rotate: radians(rot),
    borderColor: strokeColor,
    borderWidth: LUCIDE_STROKE,
    borderLineCap: LineCapStyle.Round
  } as const;

  for (const d of segments) {
    page.drawSvgPath(d, strokeOpts);
  }
}

type LogoPlaceResult = {
  dw: number;
  dh: number;
  x: number;
  /** PDF y of image bottom edge (lower y = further down page). */
  bottomY: number;
};

export function computeLogoPlacement(
  pageWidth: number,
  pageHeight: number,
  margin: number,
  logoPad: number,
  logoBox: number,
  img: PDFImage | null,
  corner: "tl" | "tr"
): LogoPlaceResult | null {
  if (!img) return null;
  const iw = img.width;
  const ih = img.height;
  const scale = Math.min(logoBox / iw, logoBox / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  const bottomY = pageHeight - margin - logoPad - dh;
  const x =
    corner === "tl"
      ? margin + logoPad
      : pageWidth - margin - logoPad - dw;
  return { dw, dh, bottomY, x };
}

/** Approximate cap-height / descender for Sora SemiBold embedded at size s (PDF baseline metrics). */
export function titleMetricsAtSize(s: number): { capH: number; desc: number; lineHeight: number } {
  return {
    capH: s * 0.73,
    desc: s * 0.22,
    /** Baseline-to-baseline step = 100% of font size (tight multi-line titles). */
    lineHeight: s * 1.05
  };
}

/** Open Sans metrics for venue (bold) and date (regular) lines. */
export function bodyMetricsAtSize(s: number): { capH: number; desc: number; lineHeight: number } {
  return {
    capH: s * 0.72,
    desc: s * 0.23,
    lineHeight: s * 1.05
  };
}

/** Geometry for drawing dual-event content; `null` when `dualColumn` is false. */
type DualDrawPlan =
  | {
      kind: "sideBySide";
      firstLineY: number;
      lineHeight: number;
      arrowCyLeft: number | null;
      arrowCyRight: number | null;
    }
  | {
      kind: "stackedPortrait";
      lineHeight: number;
      event1FirstLineY: number;
      event2FirstLineY: number;
      centerX: number;
      arrowCy1: number | null;
      arrowCy2: number | null;
      dividerLineY: number;
      dividerX1: number;
      dividerX2: number;
      dividerThickness: number;
    }
  | {
      kind: "stackedLandscape";
      lineHeight: number;
      event1FirstLineY: number;
      event2FirstLineY: number;
      textX: number;
      arrow1Cx: number;
      arrow1Cy: number;
      arrow2Cx: number;
      arrow2Cy: number;
      dividerLineY: number;
      dividerX1: number;
      dividerX2: number;
      dividerThickness: number;
    };

type SignageLayout = {
  titleSize: number;
  titleLines: string[];
  /** When true, use `leftTitleLines` / `rightTitleLines` and `dualDraw` for dual-event signs. */
  dualColumn: boolean;
  leftTitleLines: string[];
  rightTitleLines: string[];
  cxLeft: number;
  cxRight: number;
  firstLineY: number;
  lineHeight: number;
  venueLines: string[];
  venueSize: number;
  venueLineHeight: number;
  venueFirstBaselineY: number;
  subVenueLines: string[];
  subVenueFirstBaselineY: number;
  dateLines: string[];
  dateSize: number;
  dateLineHeight: number;
  dateFirstBaselineY: number;
  /** Slot / ad-hoc message (single-event signs only); starts at venue size, may shrink to date size to fit. */
  messageLines?: string[];
  messageSize?: number;
  messageLineHeight?: number;
  messageFirstBaselineY?: number;
  /** Event 2 meta (dual signs only). Uses the same `venueSize` / `dateSize` / line heights as event 1. */
  rightVenueLines: string[];
  rightSubVenueLines: string[];
  rightDateLines: string[];
  rightVenueFirstBaselineY: number;
  rightSubVenueFirstBaselineY: number;
  rightDateFirstBaselineY: number;
  /** Single-column arrow centre y; always `null` when `dualColumn`. */
  cy: number | null;
  arrowSize: number;
  /** Left column arrow (single mode: only arrow drawn when not `"none"`). */
  arrow: SignageArrowDirection;
  /** Right column (dual mode only; `"none"` in single mode). */
  rightArrow: SignageArrowDirection;
  dualDraw: DualDrawPlan | null;
};

function computeMetaBaselinesFromContentFloor(
  floorY: number,
  vn: number,
  sn: number,
  dn: number,
  gapAfterTitle: number,
  gapVenueSub: number,
  gapVenueDate: number,
  vCap: number,
  vLh: number,
  vDesc: number,
  dCap: number,
  dLh: number,
  dDesc: number
): {
  venueFirstBaselineY: number;
  subVenueFirstBaselineY: number;
  dateFirstBaselineY: number;
  metaLowestY: number;
} {
  let bottomAfterTitle = floorY;
  let venueFirstBaselineY = 0;
  let subVenueFirstBaselineY = 0;
  let dateFirstBaselineY = 0;

  if (vn > 0) {
    venueFirstBaselineY = bottomAfterTitle - gapAfterTitle - vCap;
    const lastVenueBaseline = venueFirstBaselineY - (vn - 1) * vLh;
    bottomAfterTitle = lastVenueBaseline - vDesc;
  }

  if (sn > 0) {
    const g = vn > 0 ? gapVenueSub : gapAfterTitle;
    subVenueFirstBaselineY = bottomAfterTitle - g - vCap;
    const lastSubBaseline = subVenueFirstBaselineY - (sn - 1) * vLh;
    bottomAfterTitle = lastSubBaseline - vDesc;
  }

  if (dn > 0) {
    const g = vn > 0 || sn > 0 ? gapVenueDate : gapAfterTitle;
    dateFirstBaselineY = bottomAfterTitle - g - dCap;
    bottomAfterTitle = dateFirstBaselineY - (dn - 1) * dLh - dDesc;
  }

  return { venueFirstBaselineY, subVenueFirstBaselineY, dateFirstBaselineY, metaLowestY: bottomAfterTitle };
}

/** Centre venue / sub-venue / date under `cx` (each line’s bounding box centred). */
function drawSignageMetaCentered(
  page: PDFPage,
  cx: number,
  layout: {
    venueLines: string[];
    subVenueLines: string[];
    dateLines: string[];
    venueSize: number;
    dateSize: number;
    venueLineHeight: number;
    dateLineHeight: number;
    venueFirstBaselineY: number;
    subVenueFirstBaselineY: number;
    dateFirstBaselineY: number;
  },
  fonts: { body: PDFFont; bodyBold: PDFFont },
  textColor: ReturnType<typeof rgb>
): void {
  const { body, bodyBold } = fonts;
  if (layout.venueLines.length > 0) {
    for (let i = 0; i < layout.venueLines.length; i++) {
      const line = layout.venueLines[i]!;
      const lw = textWidth(bodyBold, line, layout.venueSize);
      page.drawText(line, {
        x: cx - lw / 2,
        y: layout.venueFirstBaselineY - i * layout.venueLineHeight,
        font: bodyBold,
        size: layout.venueSize,
        color: textColor
      });
    }
  }
  if (layout.subVenueLines.length > 0) {
    for (let i = 0; i < layout.subVenueLines.length; i++) {
      const line = layout.subVenueLines[i]!;
      const lw = textWidth(body, line, layout.venueSize);
      page.drawText(line, {
        x: cx - lw / 2,
        y: layout.subVenueFirstBaselineY - i * layout.venueLineHeight,
        font: body,
        size: layout.venueSize,
        color: textColor
      });
    }
  }
  if (layout.dateLines.length > 0) {
    for (let i = 0; i < layout.dateLines.length; i++) {
      const line = layout.dateLines[i]!;
      const lw = textWidth(body, line, layout.dateSize);
      page.drawText(line, {
        x: cx - lw / 2,
        y: layout.dateFirstBaselineY - i * layout.dateLineHeight,
        font: body,
        size: layout.dateSize,
        color: textColor
      });
    }
  }
}

function layoutSignageContent(
  pageWidth: number,
  pageHeight: number,
  margin: number,
  borderH: number,
  borderW: number,
  eventName: string,
  venueLine: string,
  subVenueLine: string,
  dateLine: string,
  messageLine: string,
  titleFont: PDFFont,
  bodyFont: PDFFont,
  bodyBoldFont: PDFFont,
  paperSize: PaperSize,
  arrow: SignageArrowDirection,
  /** Min PDF y across placed logo bottoms; when no logos, top inner band reference. */
  logoRowBottomY: number
): SignageLayout {
  const titleMaxW = borderW - mmToPt(24);
  /** Large signage type; layout shrinks down to minTitleSize when space is tight. */
  const titleSizeCap = 110;
  const preferredTitleSize = Math.min(
    titleSizeCap,
    Math.max(22, pageHeight * (paperSize === "A3" ? 0.093 : 0.132))
  );
  /** A3 only: nudge the title block down from the logo band — extra vertical room on large sheets. */
  const titleDropFromCeiling = paperSize === "A3" ? mmToPt(12) : 0;
  const gapBelowLogo = mmToPt(10);
  const arrowEdgePad = mmToPt(6);
  const textBottomPad = mmToPt(8);

  const innerBottom = margin + INNER_BORDER_INSET;
  const innerTop = margin + borderH - INNER_BORDER_INSET;

  const hasArrow = arrow !== "none";
  const minDim = Math.min(pageWidth, pageHeight);
  /** Preferred arrow centre: ¼ of inner height above inner bottom (pinned low on the sign). */
  const innerSpan = innerTop - innerBottom;
  const cyTarget = hasArrow ? innerBottom + innerSpan * 0.25 : 0;

  const name = fitTextToFont(eventName.trim() || "Event", titleFont);
  const vRaw = venueLine.trim();
  const sRaw = subVenueLine.trim();
  const dRaw = dateLine.trim();
  const mRaw = messageLine.trim();

  /**
   * Fallbacks used only to make room for a message:
   * - `messageSize`: message font size (default: venue size).
   * - `arrowScale`: fraction of the normal arrow size.
   * - `tightArrowBox`: reserve the arrow's real vertical extent (left/right arrows are much shorter than wide)
   *   instead of the square box used by default.
   */
  const tryLayoutAtSize = (
    titleSize: number,
    allow: WordSplitAllowance,
    step: CompactStep,
    fit: { messageSize?: number; arrowScale?: number; tightArrowBox?: boolean } = {}
  ): SignageLayout | null => {
    const { messageSize: messageSizeOverride, arrowScale = 1, tightArrowBox = step.compact } = fit;
    const gapTitleArrow = mmToPt(14) * step.gap;
    const gapAfterTitle = mmToPt(10) * step.gap;
    /** Between main venue block and sub-venue line. */
    const gapVenueSub = mmToPt(4) * step.gap;
    const gapVenueDate = mmToPt(5) * step.gap;
    /** Between the title / venue / date block and the profile message (set apart so it reads with the arrow). */
    const gapBeforeMessage = mmToPt(10) * step.gap;
    const wrap = signageWrapper();
    const measure = (t: string) => textWidth(titleFont, t, titleSize);
    const titleLines = wrap.title(name, measure, titleMaxW);
    const n = titleLines.length;
    const { capH, desc, lineHeight } = titleMetricsAtSize(titleSize);

    const arrowSize = hasArrow ? minDim * 0.28 * step.arrow * arrowScale : 0;
    /** Lucide move-left / move-right span y 8–16 of 24 (+ stroke), so ~0.21 of the size each side of centre. */
    const horizontalArrow = arrow === "left" || arrow === "right";
    const arrowHalf = arrowSize * (tightArrowBox && horizontalArrow ? 0.25 : 0.52);
    const cyMin = hasArrow ? innerBottom + arrowHalf + arrowEdgePad : 0;
    const cyMax = hasArrow ? innerTop - arrowHalf - arrowEdgePad : 0;

    const { venueSize, dateSize } = metaSizesForTitle(titleSize, step);
    const messageSize = messageSizeOverride ?? venueSize;
    const { capH: vCap, desc: vDesc, lineHeight: vLh } = bodyMetricsAtSize(venueSize);
    const { capH: mCap, desc: mDesc, lineHeight: mLh } = bodyMetricsAtSize(messageSize);
    const { capH: dCap, desc: dDesc, lineHeight: dLh } = bodyMetricsAtSize(dateSize);
    const metaMaxW = borderW - mmToPt(28);
    const venueLines = vRaw
      ? wrap.meta(vRaw, (t) => textWidth(bodyBoldFont, t, venueSize), metaMaxW)
      : [];
    const subVenueLines = sRaw
      ? wrap.meta(sRaw, (t) => textWidth(bodyFont, t, venueSize), metaMaxW)
      : [];
    const dateLines = dRaw
      ? wrap.meta(dRaw, (t) => textWidth(bodyFont, t, dateSize), metaMaxW)
      : [];
    const messageLines = mRaw
      ? wrap.metaMultiline(mRaw, (t) => textWidth(bodyBoldFont, t, messageSize), metaMaxW)
      : [];
    if (wrap.exceeds(allow)) return null;

    const vn = venueLines.length;
    const sn = subVenueLines.length;
    const dn = dateLines.length;
    const mn = messageLines.length;

    const computeK0 = (): number => {
      let k = (n - 1) * lineHeight + desc;
      if (vn > 0) {
        k += gapAfterTitle + vCap + (vn - 1) * vLh + vDesc;
      }
      if (sn > 0) {
        const g = vn > 0 ? gapVenueSub : gapAfterTitle;
        k += g + vCap + (sn - 1) * vLh + vDesc;
      }
      if (dn > 0) {
        const g = vn > 0 || sn > 0 ? gapVenueDate : gapAfterTitle;
        k += g + dCap + (dn - 1) * dLh + dDesc;
      }
      if (mn > 0) {
        k += gapBeforeMessage + mCap + (mn - 1) * mLh + mDesc;
      }
      return k;
    };

    const computeBaselines = (
      firstLineY: number
    ): {
      venueFirstBaselineY: number;
      subVenueFirstBaselineY: number;
      dateFirstBaselineY: number;
      messageFirstBaselineY: number;
    } => {
      const titleBottom = firstLineY - (n - 1) * lineHeight - desc;
      let venueFirstBaselineY = 0;
      let subVenueFirstBaselineY = 0;
      let dateFirstBaselineY = 0;
      let messageFirstBaselineY = 0;

      let bottomAfterTitle = titleBottom;
      if (vn > 0) {
        venueFirstBaselineY = bottomAfterTitle - gapAfterTitle - vCap;
        const lastVenueBaseline = venueFirstBaselineY - (vn - 1) * vLh;
        bottomAfterTitle = lastVenueBaseline - vDesc;
      }

      if (sn > 0) {
        const g = vn > 0 ? gapVenueSub : gapAfterTitle;
        subVenueFirstBaselineY = bottomAfterTitle - g - vCap;
        const lastSubBaseline = subVenueFirstBaselineY - (sn - 1) * vLh;
        bottomAfterTitle = lastSubBaseline - vDesc;
      }

      if (dn > 0) {
        const g = vn > 0 || sn > 0 ? gapVenueDate : gapAfterTitle;
        dateFirstBaselineY = bottomAfterTitle - g - dCap;
        bottomAfterTitle = dateFirstBaselineY - (dn - 1) * dLh - dDesc;
      }

      if (mn > 0) {
        messageFirstBaselineY = bottomAfterTitle - gapBeforeMessage - mCap;
      }

      return { venueFirstBaselineY, subVenueFirstBaselineY, dateFirstBaselineY, messageFirstBaselineY };
    };

    const buildLayout = (
      firstLineY: number,
      cy: number | null,
      asz: number
    ): SignageLayout => {
      const { venueFirstBaselineY, subVenueFirstBaselineY, dateFirstBaselineY, messageFirstBaselineY } =
        computeBaselines(firstLineY);
      return {
        titleSize,
        titleLines,
        dualColumn: false,
        leftTitleLines: [],
        rightTitleLines: [],
        cxLeft: 0,
        cxRight: 0,
        firstLineY,
        lineHeight,
        venueLines,
        venueSize,
        venueLineHeight: vLh,
        venueFirstBaselineY,
        subVenueLines,
        subVenueFirstBaselineY,
        dateLines,
        dateSize,
        dateLineHeight: dLh,
        dateFirstBaselineY,
        messageLines,
        messageSize,
        messageLineHeight: mLh,
        messageFirstBaselineY,
        rightVenueLines: [],
        rightSubVenueLines: [],
        rightDateLines: [],
        rightVenueFirstBaselineY: 0,
        rightSubVenueFirstBaselineY: 0,
        rightDateFirstBaselineY: 0,
        cy,
        arrowSize: asz,
        arrow,
        rightArrow: "none",
        dualDraw: null
      };
    };

    /** Highest baseline allowed so cap height stays below logo band. */
    const firstLineYMax = logoRowBottomY - gapBelowLogo - capH;
    /** Top / bottom of the inner vertical band for title placement (PDF y; larger = higher on page). */
    const titleBandTop = logoRowBottomY - gapBelowLogo;
    const titleBandBottom = innerBottom + textBottomPad;

    if (hasArrow && cyMin > cyMax) {
      return null;
    }

    const K0 = computeK0();

    if (!hasArrow) {
      const mid = (titleBandTop + titleBandBottom) / 2;
      const firstLineYCentered = mid - (capH - K0) / 2;
      const firstLineYMin = titleBandBottom + K0;
      if (firstLineYMin > firstLineYMax + 1e-6) {
        return null;
      }
      const firstLineY = Math.max(firstLineYMin, Math.min(firstLineYMax, firstLineYCentered));
      return buildLayout(firstLineY, null, 0);
    }

    const firstLineY = firstLineYMax - titleDropFromCeiling;
    const metaBottom = firstLineY - K0;
    const cyUpper = metaBottom - gapTitleArrow - arrowHalf;
    if (cyUpper < cyMin) {
      return null;
    }

    const cyIdeal = Math.min(cyTarget, cyUpper, cyMax);
    const cy = Math.max(cyMin, cyIdeal);
    if (cy > cyUpper + 1e-6) {
      return null;
    }

    return buildLayout(firstLineY, cy, arrowSize);
  };

  /**
   * A message should not shrink the whole sign: at each title size, first reserve only the arrow's real height,
   * then let the message get smaller (and so wrap differently) down to the date size, then let the arrow shrink a
   * little, before giving up on that title size.
   * Signs without a message keep the original title-only shrink.
   */
  const tryFitAtSize = (titleSize: number, allow: WordSplitAllowance, step: CompactStep): SignageLayout | null => {
    const fitted = tryLayoutAtSize(titleSize, allow, step);
    if (fitted || !mRaw) return fitted;
    const { venueSize, dateSize } = metaSizesForTitle(titleSize, step);
    for (let messageSize = venueSize; messageSize > dateSize; messageSize -= 2) {
      const l = tryLayoutAtSize(titleSize, allow, step, { messageSize, tightArrowBox: true });
      if (l) return l;
    }
    for (const arrowScale of hasArrow ? [1, 0.9, 0.8, 0.7] : [1]) {
      const l = tryLayoutAtSize(titleSize, allow, step, { messageSize: dateSize, arrowScale, tightArrowBox: true });
      if (l) return l;
    }
    return null;
  };

  const layout = fitSignageCompacting(preferredTitleSize, Boolean(vRaw || sRaw || dRaw), hasLineBreak(name), tryFitAtSize);
  if (!layout) {
    throw new Error("Signage: event title cannot be laid out on this page (logos + title + arrow).");
  }
  return layout;
}

function layoutDualSideBySide(
  pageWidth: number,
  pageHeight: number,
  margin: number,
  borderH: number,
  borderW: number,
  eventNameLeft: string,
  eventNameRight: string,
  venueLine: string,
  subVenueLine: string,
  dateLine: string,
  venueLineR: string,
  subVenueLineR: string,
  dateLineR: string,
  titleFont: PDFFont,
  bodyFont: PDFFont,
  bodyBoldFont: PDFFont,
  paperSize: PaperSize,
  leftArrow: SignageArrowDirection,
  rightArrow: SignageArrowDirection,
  logoRowBottomY: number
): SignageLayout {
  const titleGutter = mmToPt(10);
  const colW = (borderW - titleGutter) / 2;
  const titleMaxWCol = colW - mmToPt(8);
  const metaMaxWColVenue = colW - mmToPt(12);
  const cxLeft = margin + colW / 2;
  const cxRight = margin + colW + titleGutter + colW / 2;

  const titleSizeCap = 110;
  const preferredTitleSize = Math.min(
    titleSizeCap,
    Math.max(20, pageHeight * (paperSize === "A3" ? 0.086 : 0.122))
  );
  const titleDropFromCeiling = paperSize === "A3" ? mmToPt(12) : 0;
  const gapBelowLogo = mmToPt(10);
  const arrowEdgePad = mmToPt(6);
  const textBottomPad = mmToPt(8);

  const innerBottom = margin + INNER_BORDER_INSET;

  const hasArrow = leftArrow !== "none" || rightArrow !== "none";
  const minDim = Math.min(pageWidth, pageHeight);

  const nameL = fitTextToFont(eventNameLeft.trim() || "Event", titleFont);
  const nameR = fitTextToFont(eventNameRight.trim() || "Event", titleFont);
  const vRawL = venueLine.trim();
  const sRawL = subVenueLine.trim();
  const dRawL = dateLine.trim();
  const vRawR = venueLineR.trim();
  const sRawR = subVenueLineR.trim();
  const dRawR = dateLineR.trim();

  const tryLayoutAtSize = (titleSize: number, allow: WordSplitAllowance, step: CompactStep): SignageLayout | null => {
    const arrowSize = hasArrow ? minDim * 0.22 * step.arrow : 0;
    /** Compacted left/right arrows reserve their real height (much shorter than wide) instead of a square. */
    const flatArrows = [leftArrow, rightArrow].every((a) => a === "none" || a === "left" || a === "right");
    const arrowHalf = arrowSize * (step.compact && flatArrows ? 0.25 : 0.52);
    const gapTitleArrow = mmToPt(14) * step.gap;
    const gapAfterTitle = mmToPt(10) * step.gap;
    const gapVenueSub = mmToPt(4) * step.gap;
    const gapVenueDate = mmToPt(5) * step.gap;

    const wrap = signageWrapper();
    const measure = (t: string) => textWidth(titleFont, t, titleSize);
    const leftTitleLines = wrap.title(nameL, measure, titleMaxWCol);
    const rightTitleLines = wrap.title(nameR, measure, titleMaxWCol);
    const nL = leftTitleLines.length;
    const nR = rightTitleLines.length;
    const { capH, desc, lineHeight } = titleMetricsAtSize(titleSize);

    const { venueSize, dateSize } = metaSizesForTitle(titleSize, step);
    const { capH: vCap, desc: vDesc, lineHeight: vLh } = bodyMetricsAtSize(venueSize);
    const { capH: dCap, desc: dDesc, lineHeight: dLh } = bodyMetricsAtSize(dateSize);
    const venueLinesL = vRawL
      ? wrap.meta(vRawL, (t) => textWidth(bodyBoldFont, t, venueSize), metaMaxWColVenue)
      : [];
    const subVenueLinesL = sRawL
      ? wrap.meta(sRawL, (t) => textWidth(bodyFont, t, venueSize), metaMaxWColVenue)
      : [];
    const dateLinesL = dRawL
      ? wrap.meta(dRawL, (t) => textWidth(bodyFont, t, dateSize), metaMaxWColVenue)
      : [];
    const venueLinesR = vRawR
      ? wrap.meta(vRawR, (t) => textWidth(bodyBoldFont, t, venueSize), metaMaxWColVenue)
      : [];
    const subVenueLinesR = sRawR
      ? wrap.meta(sRawR, (t) => textWidth(bodyFont, t, venueSize), metaMaxWColVenue)
      : [];
    const dateLinesR = dRawR
      ? wrap.meta(dRawR, (t) => textWidth(bodyFont, t, dateSize), metaMaxWColVenue)
      : [];
    if (wrap.exceeds(allow)) return null;

    const vnL = venueLinesL.length;
    const snL = subVenueLinesL.length;
    const dnL = dateLinesL.length;
    const vnR = venueLinesR.length;
    const snR = subVenueLinesR.length;
    const dnR = dateLinesR.length;

    const metaDepthBelowFloor = (floorY: number, vn: number, sn: number, dn: number): number => {
      const m = computeMetaBaselinesFromContentFloor(
        floorY,
        vn,
        sn,
        dn,
        gapAfterTitle,
        gapVenueSub,
        gapVenueDate,
        vCap,
        vLh,
        vDesc,
        dCap,
        dLh,
        dDesc
      );
      return floorY - m.metaLowestY;
    };

    const refFly = 1000;
    const tbl0 = refFly - (nL - 1) * lineHeight - desc;
    const tbr0 = refFly - (nR - 1) * lineHeight - desc;
    const K0 = Math.max(
      (nL - 1) * lineHeight + desc + metaDepthBelowFloor(tbl0, vnL, snL, dnL),
      (nR - 1) * lineHeight + desc + metaDepthBelowFloor(tbr0, vnR, snR, dnR)
    );

    const buildDualSideLayout = (
      firstLineY: number,
      metaL: ReturnType<typeof computeMetaBaselinesFromContentFloor>,
      metaR: ReturnType<typeof computeMetaBaselinesFromContentFloor>,
      asz: number,
      arrowCyLeft: number | null,
      arrowCyRight: number | null
    ): SignageLayout | null => {
      if (Math.min(metaL.metaLowestY, metaR.metaLowestY) < innerBottom + textBottomPad) {
        return null;
      }
      return {
        titleSize,
        titleLines: [],
        dualColumn: true,
        leftTitleLines,
        rightTitleLines,
        cxLeft,
        cxRight,
        firstLineY,
        lineHeight,
        venueLines: venueLinesL,
        venueSize,
        venueLineHeight: vLh,
        venueFirstBaselineY: metaL.venueFirstBaselineY,
        subVenueLines: subVenueLinesL,
        subVenueFirstBaselineY: metaL.subVenueFirstBaselineY,
        dateLines: dateLinesL,
        dateSize,
        dateLineHeight: dLh,
        dateFirstBaselineY: metaL.dateFirstBaselineY,
        rightVenueLines: venueLinesR,
        rightSubVenueLines: subVenueLinesR,
        rightDateLines: dateLinesR,
        rightVenueFirstBaselineY: metaR.venueFirstBaselineY,
        rightSubVenueFirstBaselineY: metaR.subVenueFirstBaselineY,
        rightDateFirstBaselineY: metaR.dateFirstBaselineY,
        cy: null,
        arrowSize: asz,
        arrow: leftArrow,
        rightArrow,
        dualDraw: {
          kind: "sideBySide",
          firstLineY,
          lineHeight,
          arrowCyLeft,
          arrowCyRight
        }
      };
    };

    const firstLineYMax = logoRowBottomY - gapBelowLogo - capH;
    const titleBandTop = logoRowBottomY - gapBelowLogo;
    const titleBandBottom = innerBottom + textBottomPad;

    if (!hasArrow) {
      const mid = (titleBandTop + titleBandBottom) / 2;
      const firstLineYCentered = mid - (capH - K0) / 2;
      const firstLineYMin = titleBandBottom + K0;
      if (firstLineYMin > firstLineYMax + 1e-6) {
        return null;
      }
      const firstLineY = Math.max(firstLineYMin, Math.min(firstLineYMax, firstLineYCentered));
      const titleBottomL = firstLineY - (nL - 1) * lineHeight - desc;
      const titleBottomR = firstLineY - (nR - 1) * lineHeight - desc;
      const metaL = computeMetaBaselinesFromContentFloor(
        titleBottomL,
        vnL,
        snL,
        dnL,
        gapAfterTitle,
        gapVenueSub,
        gapVenueDate,
        vCap,
        vLh,
        vDesc,
        dCap,
        dLh,
        dDesc
      );
      const metaR = computeMetaBaselinesFromContentFloor(
        titleBottomR,
        vnR,
        snR,
        dnR,
        gapAfterTitle,
        gapVenueSub,
        gapVenueDate,
        vCap,
        vLh,
        vDesc,
        dCap,
        dLh,
        dDesc
      );
      return buildDualSideLayout(firstLineY, metaL, metaR, 0, null, null);
    }

    const firstLineY = firstLineYMax - titleDropFromCeiling;
    const leftTitleBottom = firstLineY - (nL - 1) * lineHeight - desc;
    const rightTitleBottom = firstLineY - (nR - 1) * lineHeight - desc;
    // Both arrows hang from the taller title so they sit level, however the two names wrap.
    const arrowRowTop = Math.min(leftTitleBottom, rightTitleBottom);
    const arrowCyLeft = leftArrow !== "none" ? arrowRowTop - gapTitleArrow - arrowHalf : null;
    const arrowCyRight = rightArrow !== "none" ? arrowRowTop - gapTitleArrow - arrowHalf : null;

    if (arrowCyLeft != null && arrowCyLeft - arrowHalf < innerBottom + arrowEdgePad) {
      return null;
    }
    if (arrowCyRight != null && arrowCyRight - arrowHalf < innerBottom + arrowEdgePad) {
      return null;
    }

    const floorL = arrowCyLeft != null ? arrowCyLeft - arrowHalf : leftTitleBottom;
    const floorR = arrowCyRight != null ? arrowCyRight - arrowHalf : rightTitleBottom;
    const metaL = computeMetaBaselinesFromContentFloor(
      floorL,
      vnL,
      snL,
      dnL,
      gapAfterTitle,
      gapVenueSub,
      gapVenueDate,
      vCap,
      vLh,
      vDesc,
      dCap,
      dLh,
      dDesc
    );
    const metaR = computeMetaBaselinesFromContentFloor(
      floorR,
      vnR,
      snR,
      dnR,
      gapAfterTitle,
      gapVenueSub,
      gapVenueDate,
      vCap,
      vLh,
      vDesc,
      dCap,
      dLh,
      dDesc
    );
    return buildDualSideLayout(firstLineY, metaL, metaR, arrowSize, arrowCyLeft, arrowCyRight);
  };

  const layout = fitSignageCompacting(preferredTitleSize, Boolean(vRawL || sRawL || dRawL || vRawR || sRawR || dRawR), hasLineBreak(nameL) || hasLineBreak(nameR), tryLayoutAtSize);
  if (!layout) {
    throw new Error("Signage: dual event titles cannot be laid out on this page (logos + titles + arrows).");
  }
  return layout;
}

function layoutDualStackedPortrait(
  _pageWidth: number,
  pageHeight: number,
  margin: number,
  borderH: number,
  borderW: number,
  eventNameLeft: string,
  eventNameRight: string,
  venueLine: string,
  subVenueLine: string,
  dateLine: string,
  venueLineR: string,
  subVenueLineR: string,
  dateLineR: string,
  titleFont: PDFFont,
  bodyFont: PDFFont,
  bodyBoldFont: PDFFont,
  paperSize: PaperSize,
  leftArrow: SignageArrowDirection,
  rightArrow: SignageArrowDirection,
  logoRowBottomY: number
): SignageLayout {
  const titleMaxW = borderW - mmToPt(24);
  const centerX = margin + borderW / 2;
  const dividerInset = mmToPt(10);
  const dividerX1 = margin + INNER_BORDER_INSET + dividerInset;
  const dividerX2 = margin + borderW - INNER_BORDER_INSET - dividerInset;
  const dividerThickness = 1.2;

  const titleSizeCap = 110;
  const preferredTitleSize = Math.min(
    titleSizeCap,
    Math.max(20, pageHeight * (paperSize === "A3" ? 0.084 : 0.118))
  );
  const titleDropFromCeiling = paperSize === "A3" ? mmToPt(12) : 0;
  const gapBelowLogo = mmToPt(10);
  const arrowEdgePad = mmToPt(6);
  const textBottomPad = mmToPt(8);

  const innerBottom = margin + INNER_BORDER_INSET;

  const hasArrow = leftArrow !== "none" || rightArrow !== "none";
  const minDim = Math.min(_pageWidth, pageHeight);

  const nameL = fitTextToFont(eventNameLeft.trim() || "Event", titleFont);
  const nameR = fitTextToFont(eventNameRight.trim() || "Event", titleFont);
  const vRawL = venueLine.trim();
  const sRawL = subVenueLine.trim();
  const dRawL = dateLine.trim();
  const vRawR = venueLineR.trim();
  const sRawR = subVenueLineR.trim();
  const dRawR = dateLineR.trim();

  const tryLayoutAtSize = (titleSize: number, allow: WordSplitAllowance, step: CompactStep): SignageLayout | null => {
    const arrowSize = hasArrow ? minDim * 0.2 * step.arrow : 0;
    const arrowHalf = arrowSize * 0.52;
    const gapTitleArrow = mmToPt(14) * step.gap;
    const gapAfterTitle = mmToPt(10) * step.gap;
    const gapVenueSub = mmToPt(4) * step.gap;
    const gapVenueDate = mmToPt(5) * step.gap;
    const gapAroundRule = mmToPt(10) * step.gap;

    const { venueSize, dateSize } = metaSizesForTitle(titleSize, step);

    const wrap = signageWrapper();
    const measure = (t: string) => textWidth(titleFont, t, titleSize);
    const leftTitleLines = wrap.title(nameL, measure, titleMaxW);
    const rightTitleLines = wrap.title(nameR, measure, titleMaxW);
    const n1 = leftTitleLines.length;
    const n2 = rightTitleLines.length;
    const { capH, desc, lineHeight } = titleMetricsAtSize(titleSize);

    const { capH: vCap, desc: vDesc, lineHeight: vLh } = bodyMetricsAtSize(venueSize);
    const { capH: dCap, desc: dDesc, lineHeight: dLh } = bodyMetricsAtSize(dateSize);
    const metaMaxW = borderW - mmToPt(28);
    const venueLinesL = vRawL
      ? wrap.meta(vRawL, (t) => textWidth(bodyBoldFont, t, venueSize), metaMaxW)
      : [];
    const subVenueLinesL = sRawL
      ? wrap.meta(sRawL, (t) => textWidth(bodyFont, t, venueSize), metaMaxW)
      : [];
    const dateLinesL = dRawL
      ? wrap.meta(dRawL, (t) => textWidth(bodyFont, t, dateSize), metaMaxW)
      : [];
    const venueLinesR = vRawR
      ? wrap.meta(vRawR, (t) => textWidth(bodyBoldFont, t, venueSize), metaMaxW)
      : [];
    const subVenueLinesR = sRawR
      ? wrap.meta(sRawR, (t) => textWidth(bodyFont, t, venueSize), metaMaxW)
      : [];
    const dateLinesR = dRawR
      ? wrap.meta(dRawR, (t) => textWidth(bodyFont, t, dateSize), metaMaxW)
      : [];
    if (wrap.exceeds(allow)) return null;

    const vnL = venueLinesL.length;
    const snL = subVenueLinesL.length;
    const dnL = dateLinesL.length;
    const vnR = venueLinesR.length;
    const snR = subVenueLinesR.length;
    const dnR = dateLinesR.length;

    const firstLineYMax = logoRowBottomY - gapBelowLogo - capH;
    const firstLineY1 = firstLineYMax - titleDropFromCeiling;
    const bottom1 = firstLineY1 - (n1 - 1) * lineHeight - desc;
    const arrowCy1 = leftArrow !== "none" ? bottom1 - gapTitleArrow - arrowHalf : null;
    const afterArrow1 = arrowCy1 != null ? arrowCy1 - arrowHalf : bottom1;
    const meta1 = computeMetaBaselinesFromContentFloor(
      afterArrow1,
      vnL,
      snL,
      dnL,
      gapAfterTitle,
      gapVenueSub,
      gapVenueDate,
      vCap,
      vLh,
      vDesc,
      dCap,
      dLh,
      dDesc
    );
    const dividerLineY = meta1.metaLowestY - gapAroundRule - dividerThickness / 2;
    const firstLineY2 = dividerLineY - dividerThickness / 2 - gapAroundRule - capH;

    if (firstLineY2 >= firstLineY1 - mmToPt(1)) {
      return null;
    }

    const bottom2 = firstLineY2 - (n2 - 1) * lineHeight - desc;
    const arrowCy2 = rightArrow !== "none" ? bottom2 - gapTitleArrow - arrowHalf : null;
    const afterArrow2 = arrowCy2 != null ? arrowCy2 - arrowHalf : bottom2;
    const meta2 = computeMetaBaselinesFromContentFloor(
      afterArrow2,
      vnR,
      snR,
      dnR,
      gapAfterTitle,
      gapVenueSub,
      gapVenueDate,
      vCap,
      vLh,
      vDesc,
      dCap,
      dLh,
      dDesc
    );

    if (arrowCy1 != null && arrowCy1 - arrowHalf < innerBottom + arrowEdgePad) {
      return null;
    }
    if (arrowCy2 != null && arrowCy2 - arrowHalf < innerBottom + arrowEdgePad) {
      return null;
    }

    if (meta2.metaLowestY < innerBottom + textBottomPad) {
      return null;
    }

    return {
      titleSize,
      titleLines: [],
      dualColumn: true,
      leftTitleLines,
      rightTitleLines,
      cxLeft: centerX,
      cxRight: centerX,
      firstLineY: firstLineY1,
      lineHeight,
      venueLines: venueLinesL,
      venueSize,
      venueLineHeight: vLh,
      venueFirstBaselineY: meta1.venueFirstBaselineY,
      subVenueLines: subVenueLinesL,
      subVenueFirstBaselineY: meta1.subVenueFirstBaselineY,
      dateLines: dateLinesL,
      dateSize,
      dateLineHeight: dLh,
      dateFirstBaselineY: meta1.dateFirstBaselineY,
      rightVenueLines: venueLinesR,
      rightSubVenueLines: subVenueLinesR,
      rightDateLines: dateLinesR,
      rightVenueFirstBaselineY: meta2.venueFirstBaselineY,
      rightSubVenueFirstBaselineY: meta2.subVenueFirstBaselineY,
      rightDateFirstBaselineY: meta2.dateFirstBaselineY,
      cy: null,
      arrowSize,
      arrow: leftArrow,
      rightArrow,
      dualDraw: {
        kind: "stackedPortrait",
        lineHeight,
        event1FirstLineY: firstLineY1,
        event2FirstLineY: firstLineY2,
        centerX,
        arrowCy1,
        arrowCy2,
        dividerLineY,
        dividerX1,
        dividerX2,
        dividerThickness
      }
    };
  };

  const layout = fitSignageCompacting(preferredTitleSize, Boolean(vRawL || sRawL || dRawL || vRawR || sRawR || dRawR), hasLineBreak(nameL) || hasLineBreak(nameR), tryLayoutAtSize);
  if (!layout) {
    throw new Error("Signage: stacked portrait dual titles cannot be laid out on this page.");
  }
  return layout;
}

function layoutDualStackedLandscape(
  _pageWidth: number,
  pageHeight: number,
  margin: number,
  borderH: number,
  borderW: number,
  eventNameLeft: string,
  eventNameRight: string,
  venueLine: string,
  subVenueLine: string,
  dateLine: string,
  venueLineR: string,
  subVenueLineR: string,
  dateLineR: string,
  titleFont: PDFFont,
  bodyFont: PDFFont,
  bodyBoldFont: PDFFont,
  paperSize: PaperSize,
  leftArrow: SignageArrowDirection,
  rightArrow: SignageArrowDirection,
  logoRowBottomY: number
): SignageLayout {
  const textMaxW = borderW * 0.58;
  const textX = margin + mmToPt(14);
  const arrowCx = margin + borderW * 0.84;
  const cxMid = margin + borderW / 2;

  const titleSizeCap = 110;
  const preferredTitleSize = Math.min(
    titleSizeCap,
    Math.max(18, pageHeight * (paperSize === "A3" ? 0.08 : 0.11))
  );
  const titleDropFromCeiling = paperSize === "A3" ? mmToPt(10) : 0;
  const gapBelowLogo = mmToPt(10);
  const arrowEdgePad = mmToPt(6);
  const textBottomPad = mmToPt(8);
  const dividerInset = mmToPt(10);
  const dividerX1 = margin + INNER_BORDER_INSET + dividerInset;
  const dividerX2 = margin + borderW - INNER_BORDER_INSET - dividerInset;
  const dividerThickness = 1.2;

  const innerBottom = margin + INNER_BORDER_INSET;
  const innerTop = margin + borderH - INNER_BORDER_INSET;

  const hasArrow = leftArrow !== "none" || rightArrow !== "none";
  const minDim = Math.min(_pageWidth, pageHeight);
  /** Arrow top limit for event 1: inside the border and not up into the logo row. */
  const arrow1TopLimit = Math.min(innerTop - arrowEdgePad, logoRowBottomY);

  const nameL = fitTextToFont(eventNameLeft.trim() || "Event", titleFont);
  const nameR = fitTextToFont(eventNameRight.trim() || "Event", titleFont);
  const vRawL = venueLine.trim();
  const sRawL = subVenueLine.trim();
  const dRawL = dateLine.trim();
  const vRawR = venueLineR.trim();
  const sRawR = subVenueLineR.trim();
  const dRawR = dateLineR.trim();

  const tryLayoutAtSize = (titleSize: number, allow: WordSplitAllowance, step: CompactStep): SignageLayout | null => {
    const arrowSize = hasArrow ? minDim * 0.2 * step.arrow : 0;
    const arrowHalf = arrowSize * 0.52;
    const gapAfterTitle = mmToPt(10) * step.gap;
    const gapVenueSub = mmToPt(4) * step.gap;
    const gapVenueDate = mmToPt(5) * step.gap;
    const gapAroundRule = mmToPt(10) * step.gap;

    const { venueSize, dateSize } = metaSizesForTitle(titleSize, step);

    const wrap = signageWrapper();
    const measure = (t: string) => textWidth(titleFont, t, titleSize);
    const leftTitleLines = wrap.title(nameL, measure, textMaxW);
    const rightTitleLines = wrap.title(nameR, measure, textMaxW);
    const n1 = leftTitleLines.length;
    const n2 = rightTitleLines.length;
    const { capH, desc, lineHeight } = titleMetricsAtSize(titleSize);

    const { capH: vCap, desc: vDesc, lineHeight: vLh } = bodyMetricsAtSize(venueSize);
    const { capH: dCap, desc: dDesc, lineHeight: dLh } = bodyMetricsAtSize(dateSize);
    const metaMaxW = borderW - mmToPt(28);
    const venueLinesL = vRawL
      ? wrap.meta(vRawL, (t) => textWidth(bodyBoldFont, t, venueSize), metaMaxW)
      : [];
    const subVenueLinesL = sRawL
      ? wrap.meta(sRawL, (t) => textWidth(bodyFont, t, venueSize), metaMaxW)
      : [];
    const dateLinesL = dRawL
      ? wrap.meta(dRawL, (t) => textWidth(bodyFont, t, dateSize), metaMaxW)
      : [];
    const venueLinesR = vRawR
      ? wrap.meta(vRawR, (t) => textWidth(bodyBoldFont, t, venueSize), metaMaxW)
      : [];
    const subVenueLinesR = sRawR
      ? wrap.meta(sRawR, (t) => textWidth(bodyFont, t, venueSize), metaMaxW)
      : [];
    const dateLinesR = dRawR
      ? wrap.meta(dRawR, (t) => textWidth(bodyFont, t, dateSize), metaMaxW)
      : [];
    if (wrap.exceeds(allow)) return null;

    const vnL = venueLinesL.length;
    const snL = subVenueLinesL.length;
    const dnL = dateLinesL.length;
    const vnR = venueLinesR.length;
    const snR = subVenueLinesR.length;
    const dnR = dateLinesR.length;

    const firstLineYMax = logoRowBottomY - gapBelowLogo - capH;
    const firstLineY1 = firstLineYMax - titleDropFromCeiling;
    /**
     * Arrow centre beside a title: centred on it, but never above `topLimit`. In compact steps an arrow taller
     * than the title rises from the title's bottom edge instead, so a bigger title doesn't push it further down.
     */
    const arrowCyBeside = (firstLineY: number, n: number, topLimit: number) => {
      const textSpan = (Math.max(1, n) - 1) * lineHeight + desc;
      const centred = firstLineY - textSpan / 2;
      const cy = step.compact ? Math.max(centred, firstLineY - textSpan + arrowHalf) : centred;
      return Math.min(cy, topLimit - arrowHalf);
    };
    const arrowCy1 = arrowCyBeside(firstLineY1, n1, arrow1TopLimit);
    const row1TextBottom = firstLineY1 - (n1 - 1) * lineHeight - desc;
    const row1Bottom =
      leftArrow !== "none" ? Math.min(row1TextBottom, arrowCy1 - arrowHalf) : row1TextBottom;

    const meta1 = computeMetaBaselinesFromContentFloor(
      row1Bottom,
      vnL,
      snL,
      dnL,
      gapAfterTitle,
      gapVenueSub,
      gapVenueDate,
      vCap,
      vLh,
      vDesc,
      dCap,
      dLh,
      dDesc
    );
    const dividerLineY = meta1.metaLowestY - gapAroundRule - dividerThickness / 2;
    const firstLineY2 = dividerLineY - dividerThickness / 2 - gapAroundRule - capH;
    /** Event 2's arrow box must not cross the divider (the glyph's own padding keeps it off the rule). */
    const arrowCy2 = arrowCyBeside(firstLineY2, n2, dividerLineY - dividerThickness / 2);
    const row2TextBottom = firstLineY2 - (n2 - 1) * lineHeight - desc;
    const floorY =
      rightArrow !== "none" ? Math.min(row2TextBottom, arrowCy2 - arrowHalf) : row2TextBottom;

    if (firstLineY2 >= firstLineY1 - mmToPt(1)) {
      return null;
    }

    if (leftArrow !== "none" && arrowCy1 - arrowHalf < innerBottom + arrowEdgePad) {
      return null;
    }
    if (rightArrow !== "none" && arrowCy2 - arrowHalf < innerBottom + arrowEdgePad) {
      return null;
    }

    const meta2 = computeMetaBaselinesFromContentFloor(
      floorY,
      vnR,
      snR,
      dnR,
      gapAfterTitle,
      gapVenueSub,
      gapVenueDate,
      vCap,
      vLh,
      vDesc,
      dCap,
      dLh,
      dDesc
    );

    if (meta2.metaLowestY < innerBottom + textBottomPad) {
      return null;
    }

    return {
      titleSize,
      titleLines: [],
      dualColumn: true,
      leftTitleLines,
      rightTitleLines,
      cxLeft: cxMid,
      cxRight: cxMid,
      firstLineY: firstLineY1,
      lineHeight,
      venueLines: venueLinesL,
      venueSize,
      venueLineHeight: vLh,
      venueFirstBaselineY: meta1.venueFirstBaselineY,
      subVenueLines: subVenueLinesL,
      subVenueFirstBaselineY: meta1.subVenueFirstBaselineY,
      dateLines: dateLinesL,
      dateSize,
      dateLineHeight: dLh,
      dateFirstBaselineY: meta1.dateFirstBaselineY,
      rightVenueLines: venueLinesR,
      rightSubVenueLines: subVenueLinesR,
      rightDateLines: dateLinesR,
      rightVenueFirstBaselineY: meta2.venueFirstBaselineY,
      rightSubVenueFirstBaselineY: meta2.subVenueFirstBaselineY,
      rightDateFirstBaselineY: meta2.dateFirstBaselineY,
      cy: null,
      arrowSize,
      arrow: leftArrow,
      rightArrow,
      dualDraw: {
        kind: "stackedLandscape",
        lineHeight,
        event1FirstLineY: firstLineY1,
        event2FirstLineY: firstLineY2,
        textX,
        arrow1Cx: arrowCx,
        arrow1Cy: arrowCy1,
        arrow2Cx: arrowCx,
        arrow2Cy: arrowCy2,
        dividerLineY,
        dividerX1,
        dividerX2,
        dividerThickness
      }
    };
  };

  const layout = fitSignageCompacting(preferredTitleSize, Boolean(vRawL || sRawL || dRawL || vRawR || sRawR || dRawR), hasLineBreak(nameL) || hasLineBreak(nameR), tryLayoutAtSize);
  if (!layout) {
    throw new Error("Signage: stacked landscape dual titles cannot be laid out on this page.");
  }
  return layout;
}

function layoutSignageContentDual(
  pageWidth: number,
  pageHeight: number,
  margin: number,
  borderH: number,
  borderW: number,
  eventNameLeft: string,
  eventNameRight: string,
  venueLine: string,
  subVenueLine: string,
  dateLine: string,
  venueLineR: string,
  subVenueLineR: string,
  dateLineR: string,
  titleFont: PDFFont,
  bodyFont: PDFFont,
  bodyBoldFont: PDFFont,
  paperSize: PaperSize,
  orientation: PaperOrientation,
  leftArrow: SignageArrowDirection,
  rightArrow: SignageArrowDirection,
  logoRowBottomY: number,
  arrangement: SignageDualEventArrangement
): SignageLayout {
  if (arrangement === "stacked") {
    return orientation === "portrait"
      ? layoutDualStackedPortrait(
          pageWidth,
          pageHeight,
          margin,
          borderH,
          borderW,
          eventNameLeft,
          eventNameRight,
          venueLine,
          subVenueLine,
          dateLine,
          venueLineR,
          subVenueLineR,
          dateLineR,
          titleFont,
          bodyFont,
          bodyBoldFont,
          paperSize,
          leftArrow,
          rightArrow,
          logoRowBottomY
        )
      : layoutDualStackedLandscape(
          pageWidth,
          pageHeight,
          margin,
          borderH,
          borderW,
          eventNameLeft,
          eventNameRight,
          venueLine,
          subVenueLine,
          dateLine,
          venueLineR,
          subVenueLineR,
          dateLineR,
          titleFont,
          bodyFont,
          bodyBoldFont,
          paperSize,
          leftArrow,
          rightArrow,
          logoRowBottomY
        );
  }
  return layoutDualSideBySide(
    pageWidth,
    pageHeight,
    margin,
    borderH,
    borderW,
    eventNameLeft,
    eventNameRight,
    venueLine,
    subVenueLine,
    dateLine,
    venueLineR,
    subVenueLineR,
    dateLineR,
    titleFont,
    bodyFont,
    bodyBoldFont,
    paperSize,
    leftArrow,
    rightArrow,
    logoRowBottomY
  );
}
function isDualSignagePage(spec: SignagePageInput): boolean {
  return spec.secondaryArrow != null && spec.secondaryArrow !== "none";
}

/** The page with its wording limited to what the fonts can draw (titles are fitted to their font later). */
function printableSpec(spec: SignagePageInput, fonts: Pick<SignagePdfFonts, "title" | "body" | "bodyBold">): SignagePageInput {
  const title = (s: string) => dropUndrawableEmoji(s, [fonts.title, fonts.bodyBold]);
  const line = (s: string | undefined, font: PDFFont) => (s ? fitTextToFont(dropUndrawableEmoji(s, [font]), font) : s);
  return {
    ...spec,
    eventName: title(spec.eventName),
    secondaryEventName: spec.secondaryEventName && title(spec.secondaryEventName),
    venueLine: line(spec.venueLine, fonts.bodyBold),
    subVenueLine: line(spec.subVenueLine, fonts.body),
    dateLine: line(spec.dateLine, fonts.body),
    secondaryVenueLine: line(spec.secondaryVenueLine, fonts.bodyBold),
    secondarySubVenueLine: line(spec.secondarySubVenueLine, fonts.body),
    secondaryDateLine: line(spec.secondaryDateLine, fonts.body),
    messageLine: line(spec.messageLine, fonts.bodyBold)
  };
}

export async function renderSignagePdf(
  pages: SignagePageInput[],
  options: {
    venueBytes?: { bytes: Uint8Array; contentType?: string } | null;
    clientBytes?: { bytes: Uint8Array; contentType?: string } | null;
    /** Empty Belly poster to print portrait A4 and A3 signs on in place of the coloured border. */
    poster?: SignPosterInput | null;
  }
): Promise<Uint8Array> {
  const { doc, title: soraTitle, body, bodyBold } = await createDocWithFonts();
  const poster = await embedSignPoster(doc, options.poster);
  let venueImg: PDFImage | null = null;
  let clientImg: PDFImage | null = null;
  if (options.venueBytes) {
    venueImg = await embedRasterBytes(doc, options.venueBytes.bytes);
  }
  if (options.clientBytes) {
    clientImg = await embedRasterBytes(doc, options.clientBytes.bytes);
  }
  const logos = { venue: venueImg, client: clientImg };

  for (const rawSpec of pages) {
    const spec = printableSpec(rawSpec, { title: soraTitle, body, bodyBold });
    const page = doc.addPage(signagePageDimensions(spec.paperSize, spec.orientation));
    const area = beginSignPage(page, spec.paperSize, spec.orientation, poster);
    const { width: pageWidth, height: pageHeight, margin } = area;
    const theme = spec.theme;
    const primary = hexToRgb(theme.primaryColor, "#012f43");
    const accent = hexToRgb(theme.accentColor, "#acc1cb");
    const textColor = hexToRgb(theme.textColor, "#0d1f28");
    /** One title font per page so both event names on a two-event sign match. */
    const title = titleFontFor(
      isDualSignagePage(spec) ? [spec.eventName, spec.secondaryEventName ?? ""] : [spec.eventName],
      soraTitle,
      bodyBold
    );

    const borderW = pageWidth - 2 * margin;
    const borderH = pageHeight - 2 * margin;
    if (!area.onPoster) drawSignageBorder(page, { x: margin, y: margin, width: borderW, height: borderH, primary, accent });

    const logoBox = Math.min(mmToPt(42), borderW * 0.22);
    const logoPad = mmToPt(8);
    const venuePl = computeLogoPlacement(
      pageWidth,
      pageHeight,
      margin,
      logoPad,
      logoBox,
      logos.venue,
      "tl"
    );
    const clientPl = computeLogoPlacement(
      pageWidth,
      pageHeight,
      margin,
      logoPad,
      logoBox,
      logos.client,
      "tr"
    );
    /** Lowermost logo bottom (smallest y); without logos, top header band (same rule as dh→0). */
    let logoRowBottomY = pageHeight - margin - logoPad;
    if (venuePl) logoRowBottomY = Math.min(logoRowBottomY, venuePl.bottomY);
    if (clientPl) logoRowBottomY = Math.min(logoRowBottomY, clientPl.bottomY);

    const venueLineR = spec.secondaryVenueLine ?? spec.venueLine ?? "";
    const subVenueLineR = spec.secondarySubVenueLine ?? spec.subVenueLine ?? "";
    const dateLineR = spec.secondaryDateLine ?? spec.dateLine ?? "";

    const layout = isDualSignagePage(spec)
      ? layoutSignageContentDual(
          pageWidth,
          pageHeight,
          margin,
          borderH,
          borderW,
          spec.eventName,
          spec.secondaryEventName ?? "",
          spec.venueLine ?? "",
          spec.subVenueLine ?? "",
          spec.dateLine ?? "",
          venueLineR,
          subVenueLineR,
          dateLineR,
          title,
          body,
          bodyBold,
          spec.paperSize,
          spec.orientation,
          spec.arrow,
          spec.secondaryArrow!,
          logoRowBottomY,
          spec.dualEventArrangement ?? "sideBySide"
        )
      : layoutSignageContent(
          pageWidth,
          pageHeight,
          margin,
          borderH,
          borderW,
          spec.eventName,
          spec.venueLine ?? "",
          spec.subVenueLine ?? "",
          spec.dateLine ?? "",
          spec.messageLine ?? "",
          title,
          body,
          bodyBold,
          spec.paperSize,
          spec.arrow,
          logoRowBottomY
        );

    if (venuePl && logos.venue) {
      page.drawImage(logos.venue, {
        x: venuePl.x,
        y: venuePl.bottomY,
        width: venuePl.dw,
        height: venuePl.dh
      });
    }
    if (clientPl && logos.client) {
      page.drawImage(logos.client, {
        x: clientPl.x,
        y: clientPl.bottomY,
        width: clientPl.dw,
        height: clientPl.dh
      });
    }

    if (layout.dualColumn && layout.dualDraw) {
      const d = layout.dualDraw;
      if (d.kind === "sideBySide") {
        const fl = d.firstLineY;
        const nRows = Math.max(layout.leftTitleLines.length, layout.rightTitleLines.length);
        for (let i = 0; i < nRows; i++) {
          const y = fl - i * d.lineHeight;
          if (i < layout.leftTitleLines.length) {
            const line = layout.leftTitleLines[i]!;
            const lw = textWidth(title, line, layout.titleSize);
            page.drawText(line, {
              x: layout.cxLeft - lw / 2,
              y,
              font: title,
              size: layout.titleSize,
              color: textColor
            });
          }
          if (i < layout.rightTitleLines.length) {
            const line = layout.rightTitleLines[i]!;
            const lw = textWidth(title, line, layout.titleSize);
            page.drawText(line, {
              x: layout.cxRight - lw / 2,
              y,
              font: title,
              size: layout.titleSize,
              color: textColor
            });
          }
        }
        if (d.arrowCyLeft !== null && layout.arrow !== "none") {
          drawSignageLucideArrow(page, layout.cxLeft, d.arrowCyLeft, layout.arrowSize, layout.arrow, primary);
        }
        if (d.arrowCyRight !== null && layout.rightArrow !== "none") {
          drawSignageLucideArrow(page, layout.cxRight, d.arrowCyRight, layout.arrowSize, layout.rightArrow, primary);
        }
        drawSignageMetaCentered(
          page,
          layout.cxLeft,
          {
            venueLines: layout.venueLines,
            subVenueLines: layout.subVenueLines,
            dateLines: layout.dateLines,
            venueSize: layout.venueSize,
            dateSize: layout.dateSize,
            venueLineHeight: layout.venueLineHeight,
            dateLineHeight: layout.dateLineHeight,
            venueFirstBaselineY: layout.venueFirstBaselineY,
            subVenueFirstBaselineY: layout.subVenueFirstBaselineY,
            dateFirstBaselineY: layout.dateFirstBaselineY
          },
          { body, bodyBold },
          textColor
        );
        drawSignageMetaCentered(
          page,
          layout.cxRight,
          {
            venueLines: layout.rightVenueLines,
            subVenueLines: layout.rightSubVenueLines,
            dateLines: layout.rightDateLines,
            venueSize: layout.venueSize,
            dateSize: layout.dateSize,
            venueLineHeight: layout.venueLineHeight,
            dateLineHeight: layout.dateLineHeight,
            venueFirstBaselineY: layout.rightVenueFirstBaselineY,
            subVenueFirstBaselineY: layout.rightSubVenueFirstBaselineY,
            dateFirstBaselineY: layout.rightDateFirstBaselineY
          },
          { body, bodyBold },
          textColor
        );
      } else if (d.kind === "stackedPortrait") {
        const cx = d.centerX;
        const lh = d.lineHeight;
        for (let i = 0; i < layout.leftTitleLines.length; i++) {
          const line = layout.leftTitleLines[i]!;
          const lw = textWidth(title, line, layout.titleSize);
          page.drawText(line, {
            x: cx - lw / 2,
            y: d.event1FirstLineY - i * lh,
            font: title,
            size: layout.titleSize,
            color: textColor
          });
        }
        if (d.arrowCy1 !== null && layout.arrow !== "none") {
          drawSignageLucideArrow(page, cx, d.arrowCy1, layout.arrowSize, layout.arrow, primary);
        }
        drawSignageMetaCentered(
          page,
          cx,
          {
            venueLines: layout.venueLines,
            subVenueLines: layout.subVenueLines,
            dateLines: layout.dateLines,
            venueSize: layout.venueSize,
            dateSize: layout.dateSize,
            venueLineHeight: layout.venueLineHeight,
            dateLineHeight: layout.dateLineHeight,
            venueFirstBaselineY: layout.venueFirstBaselineY,
            subVenueFirstBaselineY: layout.subVenueFirstBaselineY,
            dateFirstBaselineY: layout.dateFirstBaselineY
          },
          { body, bodyBold },
          textColor
        );
        page.drawLine({
          start: { x: d.dividerX1, y: d.dividerLineY },
          end: { x: d.dividerX2, y: d.dividerLineY },
          thickness: d.dividerThickness,
          color: accent
        });
        for (let i = 0; i < layout.rightTitleLines.length; i++) {
          const line = layout.rightTitleLines[i]!;
          const lw = textWidth(title, line, layout.titleSize);
          page.drawText(line, {
            x: cx - lw / 2,
            y: d.event2FirstLineY - i * lh,
            font: title,
            size: layout.titleSize,
            color: textColor
          });
        }
        if (d.arrowCy2 !== null && layout.rightArrow !== "none") {
          drawSignageLucideArrow(page, cx, d.arrowCy2, layout.arrowSize, layout.rightArrow, primary);
        }
        drawSignageMetaCentered(
          page,
          cx,
          {
            venueLines: layout.rightVenueLines,
            subVenueLines: layout.rightSubVenueLines,
            dateLines: layout.rightDateLines,
            venueSize: layout.venueSize,
            dateSize: layout.dateSize,
            venueLineHeight: layout.venueLineHeight,
            dateLineHeight: layout.dateLineHeight,
            venueFirstBaselineY: layout.rightVenueFirstBaselineY,
            subVenueFirstBaselineY: layout.rightSubVenueFirstBaselineY,
            dateFirstBaselineY: layout.rightDateFirstBaselineY
          },
          { body, bodyBold },
          textColor
        );
      } else {
        const lh = d.lineHeight;
        const tx = d.textX;
        for (let i = 0; i < layout.leftTitleLines.length; i++) {
          const line = layout.leftTitleLines[i]!;
          page.drawText(line, {
            x: tx,
            y: d.event1FirstLineY - i * lh,
            font: title,
            size: layout.titleSize,
            color: textColor
          });
        }
        if (layout.arrow !== "none") {
          drawSignageLucideArrow(page, d.arrow1Cx, d.arrow1Cy, layout.arrowSize, layout.arrow, primary);
        }
        drawSignageMetaCentered(
          page,
          margin + borderW / 2,
          {
            venueLines: layout.venueLines,
            subVenueLines: layout.subVenueLines,
            dateLines: layout.dateLines,
            venueSize: layout.venueSize,
            dateSize: layout.dateSize,
            venueLineHeight: layout.venueLineHeight,
            dateLineHeight: layout.dateLineHeight,
            venueFirstBaselineY: layout.venueFirstBaselineY,
            subVenueFirstBaselineY: layout.subVenueFirstBaselineY,
            dateFirstBaselineY: layout.dateFirstBaselineY
          },
          { body, bodyBold },
          textColor
        );
        page.drawLine({
          start: { x: d.dividerX1, y: d.dividerLineY },
          end: { x: d.dividerX2, y: d.dividerLineY },
          thickness: d.dividerThickness,
          color: accent
        });
        for (let i = 0; i < layout.rightTitleLines.length; i++) {
          const line = layout.rightTitleLines[i]!;
          page.drawText(line, {
            x: tx,
            y: d.event2FirstLineY - i * lh,
            font: title,
            size: layout.titleSize,
            color: textColor
          });
        }
        if (layout.rightArrow !== "none") {
          drawSignageLucideArrow(page, d.arrow2Cx, d.arrow2Cy, layout.arrowSize, layout.rightArrow, primary);
        }
        drawSignageMetaCentered(
          page,
          margin + borderW / 2,
          {
            venueLines: layout.rightVenueLines,
            subVenueLines: layout.rightSubVenueLines,
            dateLines: layout.rightDateLines,
            venueSize: layout.venueSize,
            dateSize: layout.dateSize,
            venueLineHeight: layout.venueLineHeight,
            dateLineHeight: layout.dateLineHeight,
            venueFirstBaselineY: layout.rightVenueFirstBaselineY,
            subVenueFirstBaselineY: layout.rightSubVenueFirstBaselineY,
            dateFirstBaselineY: layout.rightDateFirstBaselineY
          },
          { body, bodyBold },
          textColor
        );
      }
    } else if (!layout.dualColumn) {
      for (let i = 0; i < layout.titleLines.length; i++) {
        const line = layout.titleLines[i]!;
        const lw = textWidth(title, line, layout.titleSize);
        const titleX = margin + (borderW - lw) / 2;
        page.drawText(line, {
          x: titleX,
          y: layout.firstLineY - i * layout.lineHeight,
          font: title,
          size: layout.titleSize,
          color: textColor
        });
      }
    }

    if (!layout.dualColumn && layout.venueLines.length > 0) {
      for (let i = 0; i < layout.venueLines.length; i++) {
        const line = layout.venueLines[i]!;
        const lw = textWidth(bodyBold, line, layout.venueSize);
        const x = margin + (borderW - lw) / 2;
        page.drawText(line, {
          x,
          y: layout.venueFirstBaselineY - i * layout.venueLineHeight,
          font: bodyBold,
          size: layout.venueSize,
          color: textColor
        });
      }
    }

    if (!layout.dualColumn && layout.subVenueLines.length > 0) {
      for (let i = 0; i < layout.subVenueLines.length; i++) {
        const line = layout.subVenueLines[i]!;
        const lw = textWidth(body, line, layout.venueSize);
        const x = margin + (borderW - lw) / 2;
        page.drawText(line, {
          x,
          y: layout.subVenueFirstBaselineY - i * layout.venueLineHeight,
          font: body,
          size: layout.venueSize,
          color: textColor
        });
      }
    }

    if (!layout.dualColumn && layout.dateLines.length > 0) {
      for (let i = 0; i < layout.dateLines.length; i++) {
        const line = layout.dateLines[i]!;
        const lw = textWidth(body, line, layout.dateSize);
        const x = margin + (borderW - lw) / 2;
        page.drawText(line, {
          x,
          y: layout.dateFirstBaselineY - i * layout.dateLineHeight,
          font: body,
          size: layout.dateSize,
          color: textColor
        });
      }
    }

    if (!layout.dualColumn && layout.messageLines && layout.messageLines.length > 0) {
      const firstY = layout.messageFirstBaselineY ?? 0;
      const size = layout.messageSize ?? layout.venueSize;
      const step = layout.messageLineHeight ?? layout.venueLineHeight;
      for (let i = 0; i < layout.messageLines.length; i++) {
        const line = layout.messageLines[i]!;
        const lw = textWidth(bodyBold, line, size);
        const x = margin + (borderW - lw) / 2;
        page.drawText(line, {
          x,
          y: firstY - i * step,
          font: bodyBold,
          size,
          color: primary
        });
      }
    }

    if (!layout.dualColumn && layout.cy !== null && layout.arrow !== "none") {
      const cx = pageWidth / 2;
      drawSignageLucideArrow(page, cx, layout.cy, layout.arrowSize, layout.arrow, primary);
    }
    area.finish();
  }

  return new Uint8Array(await doc.save());
}

