import { readFile } from "node:fs/promises";
import { type PosterMargins, posterClearBox } from "@/lib/displayBackgrounds/margins";
import { embedRasterBytes } from "@/lib/pdf/imageFormat";
import path from "node:path";
import { PDFDocument, type PDFFont, type PDFImage, radians, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import {
  ALLERGENS,
  ALLERGENS_BY_ID,
  DETAILED_ALLERGEN_IDS,
  type AllergenId,
  isDetailedAllergen,
  subtypeCellLabels
} from "@/lib/buffetMenu/allergens";
import { allItemsInOrderForLabels, flattenForDisplayMenu, type DisplayLine } from "@/lib/buffetMenu/flattenMenu";
import { dropUndrawableEmoji, fitTextToFont } from "@/lib/pdf/fontText";
import { drawLucideIconStroke, lucideCheck, lucideSquare, lucideSquareCheck } from "@/lib/pdf/lucidePdfDraw";
import type { BuffetLabelSize, BuffetMenuItem, BuffetMenuState } from "@/types/buffetMenu";

function mmToPt(mm: number): number {
  return (mm * 72) / 25.4;
}

const LIB_FONTS = path.join(process.cwd(), "lib", "fonts");
/** FSA allergen icons (Open Government Licence v3.0), one `<allergen id>.png` per allergen. */
const ALLERGEN_ICON_DIR = path.join(process.cwd(), "lib", "assets", "allergens");
const PDF_FONT_SOURCES = {
  body: path.join(LIB_FONTS, "OpenSans-Regular.ttf"),
  bodyLight: path.join(LIB_FONTS, "OpenSans-Light.ttf"),
  bodyBold: path.join(LIB_FONTS, "OpenSans-Bold.ttf"),
  bodyItalic: path.join(LIB_FONTS, "OpenSans-Italic.ttf")
};


const A4_PORTRAIT_W = mmToPt(210);
const A4_PORTRAIT_H = mmToPt(297);
const A4_LAND_W = mmToPt(297);
const A4_LAND_H = mmToPt(210);

/** Labels tile an A4 sheet exactly; label size = sheet size / grid. */
type LabelSheetFormat = {
  sheetW: number;
  sheetH: number;
  cols: number;
  rows: number;
  allergenCols: number;
  /** Max logo height as a fraction of label height. */
  logoMaxHRatio: number;
};

const LABEL_SHEET_FORMATS: Record<BuffetLabelSize, LabelSheetFormat> = {
  /* 105 × 148.5 mm, 2×2 on A4 portrait */
  a6: { sheetW: A4_PORTRAIT_W, sheetH: A4_PORTRAIT_H, cols: 2, rows: 2, allergenCols: 4, logoMaxHRatio: 0.28 },
  /* 74.25 × 105 mm, 4×2 on A4 landscape */
  a7: { sheetW: A4_LAND_W, sheetH: A4_LAND_H, cols: 4, rows: 2, allergenCols: 3, logoMaxHRatio: 0.22 }
};

/** Clear space kept at the foot of each label so a sign holder's lip doesn't cover the allergens. */
const LABEL_HOLDER_CLEARANCE_MM = 10;

/* Display menu spacing, all as fractions of the item font size so it scales with the menu. */
const DISPLAY_ITEM_GAP_RATIO = 0.38; /* extra between consecutive items */
const DISPLAY_AFTER_CATEGORY_RATIO = 0.55; /* between a category heading and its first item */
const DISPLAY_BEFORE_CATEGORY_RATIO = 0.9; /* between the previous group and the next heading */
const DISPLAY_LINE_HEIGHT = 1.25;
/** Baseline offset from the top of a line box, so ascenders stay inside the content band. */
const DISPLAY_BASELINE_FROM_TOP = 0.98;
const DISPLAY_MAX_ITEM_PT = 28;
const DISPLAY_MIN_ITEM_PT = 1;
/** Very long menus flow into extra columns rather than shrink items below this size. */
const DISPLAY_MIN_READABLE_PT = 10;
const DISPLAY_MAX_COLUMNS = 4;
const DISPLAY_COLUMN_GAP_MM = 8;

type EmbeddedFonts = { body: PDFFont; bodyBold: PDFFont; bodyItalic: PDFFont };

/** Open Sans Light for the display menu; falls back to Regular if the file is missing. */
async function loadLightForDisplayMenu(doc: PDFDocument, regular: PDFFont): Promise<PDFFont> {
  try {
    const bytes = await readFile(PDF_FONT_SOURCES.bodyLight);
    return await doc.embedFont(bytes, { subset: true });
  } catch {
    return regular;
  }
}

function wrapWords(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const t = fitTextToFont(dropUndrawableEmoji(text, [font]), font).replace(/\s+/g, " ").trim();
  if (!t) return [""];
  const words = t.split(" ");
  const lines: string[] = [];
  let cur = words[0]!;
  for (let i = 1; i < words.length; i++) {
    const trial = `${cur} ${words[i]!}`;
    if (font.widthOfTextAtSize(trial, fontSize) <= maxWidth) cur = trial;
    else {
      lines.push(cur);
      cur = words[i]!;
    }
  }
  lines.push(cur);
  return lines;
}

/**
 * Packs short labels ("Wheat", "GF Oats") into lines, joining with ", " where two fit side by side and
 * otherwise starting a new line (no trailing comma, which would cost width). Never splits a label.
 */
function packLabels(labels: string[], font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const label of labels) {
    const last = lines[lines.length - 1];
    if (last !== undefined && font.widthOfTextAtSize(`${last}, ${label}`, fontSize) <= maxWidth) {
      lines[lines.length - 1] = `${last}, ${label}`;
    } else {
      lines.push(label);
    }
  }
  return lines;
}

async function loadEmbeddedFonts(doc: PDFDocument): Promise<EmbeddedFonts> {
  const [b, bb] = await Promise.all([readFile(PDF_FONT_SOURCES.body), readFile(PDF_FONT_SOURCES.bodyBold)]);
  const [body, bodyBold] = await Promise.all([doc.embedFont(b, { subset: true }), doc.embedFont(bb, { subset: true })]);
  let bodyItalic = body;
  try {
    const bi = await readFile(PDF_FONT_SOURCES.bodyItalic);
    bodyItalic = await doc.embedFont(bi, { subset: true });
  } catch {
    /* optional file — fall back to Regular for "italic" */
  }
  return { body, bodyBold, bodyItalic };
}

async function embedImageFromBytes(doc: PDFDocument, bytes: Uint8Array): Promise<PDFImage> {
  const image = await embedRasterBytes(doc, bytes);
  if (!image) throw new Error("Logo is not a PNG or JPEG image.");
  return image;
}

type DisplayFonts = { item: PDFFont; category: PDFFont };

type DisplayBlock = {
  isCategory: boolean;
  font: PDFFont;
  size: number;
  lines: string[];
  /** Vertical space before this block's first line box (dropped at the top of a column). */
  gapBefore: number;
  /** Height of the line boxes, excluding `gapBefore`. */
  height: number;
};

/** Lays out the display menu at a given item size; every block's gap and line height derive from it. */
function layoutDisplayBlocks(
  displayLines: DisplayLine[],
  itemSize: number,
  categoryRatio: number,
  columnWidth: number,
  fonts: DisplayFonts
): DisplayBlock[] {
  const catSize = itemSize * categoryRatio;
  const blocks: DisplayBlock[] = [];
  for (let i = 0; i < displayLines.length; i++) {
    const line = displayLines[i]!;
    const prev = i > 0 ? displayLines[i - 1]! : null;
    const isCat = line.kind === "category";
    const font = isCat ? fonts.category : fonts.item;
    const size = isCat ? catSize : itemSize;
    const gapBefore = !prev
      ? 0
      : isCat
        ? itemSize * DISPLAY_BEFORE_CATEGORY_RATIO
        : prev.kind === "category"
          ? itemSize * DISPLAY_AFTER_CATEGORY_RATIO
          : itemSize * DISPLAY_ITEM_GAP_RATIO;
    const lines = wrapWords(line.title, font, size, columnWidth);
    blocks.push({ isCategory: isCat, font, size, lines, gapBefore, height: lines.length * size * DISPLAY_LINE_HEIGHT });
  }
  return blocks;
}

type DisplayColumn = { blocks: DisplayBlock[]; height: number };

/**
 * Greedily flows blocks into at most `maxColumns` columns of height `columnH`, never leaving a category
 * heading at the foot of a column without its first item. Returns null if the menu does not fit.
 */
function packDisplayColumns(blocks: DisplayBlock[], maxColumns: number, columnH: number): DisplayColumn[] | null {
  const columns: DisplayColumn[] = [{ blocks: [], height: 0 }];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    const next = block.isCategory ? blocks[i + 1] : undefined;
    let col = columns[columns.length - 1]!;
    const needed = (c: DisplayColumn) =>
      (c.blocks.length ? block.gapBefore : 0) + block.height + (next ? next.gapBefore + next.height : 0);
    if (col.blocks.length && col.height + needed(col) > columnH) {
      if (columns.length >= maxColumns) return null;
      col = { blocks: [], height: 0 };
      columns.push(col);
    }
    if (col.height + needed(col) > columnH) return null;
    col.height += (col.blocks.length ? block.gapBefore : 0) + block.height;
    col.blocks.push(block);
  }
  return columns;
}

/**
 * A4 portrait display menu: full-bleed background (an "Empty Belly poster", stretched to the page), Open Sans Light
 * (or Regular if Light is missing), centred in the poster's clear band.
 */
export async function renderBuffetDisplayMenuPdf(
  menu: BuffetMenuState,
  background: { bytes: Uint8Array; margins: PosterMargins }
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const { body, bodyBold } = await loadEmbeddedFonts(doc);
  const displayFont = await loadLightForDisplayMenu(doc, body);
  const fonts: DisplayFonts = { item: displayFont, category: bodyBold };
  const bgImage = await embedRasterBytes(doc, background.bytes);
  if (!bgImage) throw new Error("The display menu background is not a PNG or JPEG image.");

  const page = doc.addPage([A4_PORTRAIT_W, A4_PORTRAIT_H]);
  const ph = A4_PORTRAIT_H;
  const pw = A4_PORTRAIT_W;
  page.drawImage(bgImage, { x: 0, y: 0, width: pw, height: ph });

  /* Text fills the poster's clear area (set on the Settings page), kept clear of its top and bottom edges. */
  const clear = posterClearBox(background.margins, pw, ph);
  const bandInset = mmToPt(6);
  const contentBottom = clear.y + bandInset;
  const contentTop = clear.y + clear.height - bandInset;
  const contentH = contentTop - contentBottom;
  const yVC = (contentTop + contentBottom) / 2;
  const marginX = clear.x;
  const contentWidth = clear.width;
  const categoryRatio = 0.72;

  const displayLines = flattenForDisplayMenu(menu);
  if (displayLines.length === 0) {
    const emptyMsg = "Add menu items to generate this page.";
    const w = displayFont.widthOfTextAtSize(emptyMsg, 12);
    page.drawText(emptyMsg, {
      x: marginX + (contentWidth - w) / 2,
      y: yVC,
      size: 12,
      font: displayFont,
      color: rgb(0, 0, 0)
    });
    return doc.save();
  }

  const columnGap = mmToPt(DISPLAY_COLUMN_GAP_MM);
  const columnWidthFor = (n: number) => (contentWidth - (n - 1) * columnGap) / n;
  const packAt = (size: number, n: number) =>
    packDisplayColumns(layoutDisplayBlocks(displayLines, size, categoryRatio, columnWidthFor(n), fonts), n, contentH);

  /* Largest item size (to 0.1pt) at which the whole menu fits the band in `n` columns. */
  const bestSizeFor = (n: number) => {
    let lo = DISPLAY_MIN_ITEM_PT;
    let hi = DISPLAY_MAX_ITEM_PT;
    if (packAt(hi, n)) return hi;
    while (hi - lo > 0.1) {
      const mid = (lo + hi) / 2;
      if (packAt(mid, n)) lo = mid;
      else hi = mid;
    }
    return lo;
  };

  /* Fewest columns that keep text readable; if even the maximum can't, whichever count reads largest. */
  let columnCount = 1;
  let itemSize = bestSizeFor(1);
  for (let n = 2; n <= DISPLAY_MAX_COLUMNS && itemSize < DISPLAY_MIN_READABLE_PT; n++) {
    const size = bestSizeFor(n);
    if (size > itemSize) {
      itemSize = size;
      columnCount = n;
    }
  }
  const columnWidth = columnWidthFor(columnCount);
  const blocks = layoutDisplayBlocks(displayLines, itemSize, categoryRatio, columnWidth, fonts);
  const columns = packDisplayColumns(blocks, columnCount, contentH) ?? [
    { blocks, height: blocks.reduce((h, b, i) => h + (i ? b.gapBefore : 0) + b.height, 0) }
  ];

  /* Columns share a top edge; the tallest one is vertically centred in the band. */
  const tallest = Math.min(contentH, Math.max(...columns.map((c) => c.height)));
  const columnsTop = yVC + tallest / 2;
  columns.forEach((column, ci) => {
    const colLeft = marginX + ci * (columnWidth + columnGap);
    let lineTop = columnsTop;
    column.blocks.forEach((block, bi) => {
      if (bi > 0) lineTop -= block.gapBefore;
      const lineH = block.size * DISPLAY_LINE_HEIGHT;
      for (const w of block.lines) {
        const tw = block.font.widthOfTextAtSize(w, block.size);
        const x = colLeft + (columnWidth - tw) / 2;
        const y = lineTop - block.size * DISPLAY_BASELINE_FROM_TOP;
        page.drawText(w, { x, y, size: block.size, font: block.font, color: rgb(0, 0, 0) });
        lineTop -= lineH;
      }
    });
  });

  return doc.save();
}

/** Embeds the FSA icon for each allergen; a missing or unreadable file just leaves that header without one. */
async function embedAllergenIcons(doc: PDFDocument): Promise<Partial<Record<AllergenId, PDFImage>>> {
  const icons: Partial<Record<AllergenId, PDFImage>> = {};
  await Promise.all(
    ALLERGENS.map(async (a) => {
      try {
        icons[a.id] = await doc.embedPng(await readFile(path.join(ALLERGEN_ICON_DIR, `${a.id}.png`)));
      } catch {
        /* skip */
      }
    })
  );
  return icons;
}

const ink = rgb(0, 0, 0);
const lineGray = rgb(0.35, 0.35, 0.35);
/** Largest size for the cereal / nut names under a matrix tick. */
const CELL_LABEL_MAX_PT = 6.5;
/** Guest notes under a dish name: dark enough to read, a step lighter than the name itself. */
const noteInk = rgb(0.25, 0.25, 0.25);

/**
 * A4 landscape allergen matrix with FSA allergen icons over the column labels, grid lines and Lucide "check" marks in cells.
 * Paginates when items do not fit on a single page (up to MAX_BUFFET_MENU_ITEMS).
 */
export async function renderBuffetAllergenMatrixPdf(
  menu: BuffetMenuState,
  logoBytes: Uint8Array | null,
  allergenStatement = ""
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const { body, bodyBold, bodyItalic: _i } = await loadEmbeddedFonts(doc);
  void _i;
  const W = A4_LAND_W;
  const H = A4_LAND_H;
  const items = allItemsInOrderForLabels(menu);
  const allergenIcons = await embedAllergenIcons(doc);

  const margin = mmToPt(12);
  const titleSize = 18;
  const titleY = H - margin - titleSize * 0.75;
  const tableLeft = margin;
  const tableRight = W - margin;
  const tableW = tableRight - tableLeft;
  const nameColW = tableW * 0.27;
  const colW = (tableW - nameColW) / ALLERGENS.length;
  const namePadX = 4;
  const namePadBot = 4;
  const maxNameLines = 4;

  let logoImg: PDFImage | null = null;
  if (logoBytes && logoBytes.length > 0) {
    try {
      logoImg = await embedImageFromBytes(doc, logoBytes);
    } catch {
      /* skip */
    }
  }
  let logoW = 0;
  let logoH = 0;
  if (logoImg) {
    const r = Math.min(mmToPt(42) / logoImg.width, mmToPt(16) / logoImg.height);
    logoW = logoImg.width * r;
    logoH = logoImg.height * r;
  }
  /* "Date prepared" / "Prepared by" write-in lines, top left: whoever fills them in signs off the sheet. */
  const signOffSize = 10;
  const signOffLabels = ["Date prepared:", "Prepared by:"];
  const signOffLabelW = Math.max(...signOffLabels.map((l) => bodyBold.widthOfTextAtSize(l, signOffSize)));
  const signOffRuleW = mmToPt(55);
  /* Room above each rule for handwriting. */
  const signOffStep = mmToPt(10);
  const signOffFirstBaseline = H - margin - mmToPt(6);
  const signOffH = H - margin - (signOffFirstBaseline - (signOffLabels.length - 1) * signOffStep) + signOffSize * 0.25;

  /* Table starts a clear gap below whichever is tallest: the title, the logo or the sign-off lines. */
  const tableTop = H - margin - Math.max(titleSize * 0.75, logoH, signOffH) - mmToPt(8);

  /* Optional small-print statement at the foot of every page; long statements drop from 11pt to 10pt. */
  /* Cereal / nut names under a tick keep this much clear space from the column's grid lines. */
  const cellPadX = 5;
  const cellInnerW = colW - cellPadX * 2;
  /* Names too wide for a cell at full size (e.g. "Macadamia") print abbreviated on every row, with a key below.
     Decided at the largest cell size so a name reads the same everywhere in the document. */
  const abbreviated = new Map<string, string>();
  for (const it of items) {
    for (const id of DETAILED_ALLERGEN_IDS) {
      if (!it.allergens[id]) continue;
      for (const part of subtypeCellLabels(id, it.allergenDetail?.[id])) {
        if (part.abbr && bodyBold.widthOfTextAtSize(part.label, CELL_LABEL_MAX_PT) > cellInnerW) {
          abbreviated.set(part.abbr, part.keyName ?? part.label.toLowerCase());
        }
      }
    }
  }
  const abbreviationKey = abbreviated.size
    ? `Abbreviations: ${[...abbreviated].map(([abbr, name]) => `${abbr} = ${name}`).join(", ")}.`
    : "";

  /* Any abbreviation key sits above the venue's own statement, which is printed exactly as written. */
  const statementParas = [
    ...(abbreviationKey ? [abbreviationKey] : []),
    ...allergenStatement
      .split(/\r?\n/)
      .map((p) => p.trim())
      .filter(Boolean)
  ];
  let statementSize = 11;
  let statementLines: string[] = [];
  if (statementParas.length) {
    for (const size of [11, 10]) {
      statementSize = size;
      statementLines = statementParas.flatMap((p) => wrapWords(p, body, size, tableW));
      if (statementLines.length <= 4) break;
    }
  }
  const statementLH = statementSize * 1.3;
  const statementH = statementLines.length * statementLH;
  const tableBottom = margin + (statementH ? statementH + mmToPt(6) : 0);

  let fontSize = 10.5;
  let headerSize = 8.5;
  /** Clear space kept between a tilted allergen label and its column's grid lines. */
  const headerLabelPadX = 3;
  /* FSA icons sit above the labels; the FSA asks for at least 6 mm. */
  const iconPadTop = 4;
  const iconSize = Object.keys(allergenIcons).length ? Math.max(mmToPt(6), Math.min(mmToPt(10), colW - 8)) : 0;
  const iconBandH = iconSize ? iconSize + iconPadTop : 0;

  const maxAllergyLabelWidth = (hs: number) =>
    Math.max(...ALLERGENS.map((a) => bodyBold.widthOfTextAtSize(a.shortLabel, hs)));
  /**
   * Shallowest tilt (45° up to vertical) at which the longest label (e.g. "Crustacean") fits inside its column:
   * a label of width w and cap height c tilted by θ spans w·cos θ + c·sin θ across.
   */
  const headerAngleFor = (hs: number) => {
    const w = maxAllergyLabelWidth(hs);
    const cap = hs * 0.7;
    for (let deg = 45; deg < 90; deg += 5) {
      const rad = (Math.PI * deg) / 180;
      if (w * Math.cos(rad) + cap * Math.sin(rad) <= colW - headerLabelPadX * 2) return rad;
    }
    return Math.PI / 2;
  };
  /** Vertical room for one-line tilted labels (span along y = w·sin θ + c·cos θ, plus padding). */
  const headerHForTilted = (hs: number) => {
    const w = maxAllergyLabelWidth(hs);
    const rad = headerAngleFor(hs);
    return Math.max(40, w * Math.sin(rad) + hs * 0.7 * Math.cos(rad) + 18) + iconBandH;
  };

  /** Distance from top grid line to first text baseline: cap height + small gap (keeps glyphs below the line). */
  const nameTopToFirstBaseline = (s: number) => s * 0.72 + 4;
  const rowHFor = (s: number, maxLines: number) => {
    const ls = s * 1.12;
    return nameTopToFirstBaseline(s) + (maxLines - 1) * ls + s * 0.22 + namePadBot;
  };

  const nameLinesFor = (it: BuffetMenuItem, size: number) => {
    const raw = it.title.length > 200 ? it.title.slice(0, 197) + "…" : it.title;
    return wrapWords(raw, body, size, nameColW - namePadX * 2);
  };

  /* Guest notes ("Gluten: barley malt extract in the gravy") sit under the dish name in a smaller size.
     Always printed in full, however many lines: half an allergen note is worse than none. */
  const noteSizeFor = (s: number) => s * 0.8;
  const noteLineStep = (s: number) => noteSizeFor(s) * 1.18;
  const noteLinesFor = (it: BuffetMenuItem, size: number) =>
    DETAILED_ALLERGEN_IDS.flatMap((id) => {
      const note = it.allergens[id] ? it.allergenDetail?.[id]?.note?.trim() : "";
      return note
        ? wrapWords(`${ALLERGENS_BY_ID[id].shortLabel}: ${note}`, body, noteSizeFor(size), nameColW - namePadX * 2)
        : [];
    });

  /* Cereal / nut names under the tick, e.g. "Wheat, Barley" or "GF Oats". */
  const subSizeFor = (s: number) => Math.max(4.2, Math.min(CELL_LABEL_MAX_PT, s * 0.68));
  const subLineStep = (s: number) => subSizeFor(s) * 1.15;
  /* Ticks for one-line rows set the size for every tick, so a tall row or a cell with names under it
     doesn't get a bigger or smaller tick than the rest of the sheet. */
  const tickPtAt = (s: number) => Math.max(9, Math.min(20, Math.min(Math.max(22, rowHFor(s, 1)), colW) * 0.72));
  const cellPadY = 4;
  const cellLabelLinesFor = (it: BuffetMenuItem, id: AllergenId, size: number) =>
    it.allergens[id] && isDetailedAllergen(id)
      ? packLabels(
          subtypeCellLabels(id, it.allergenDetail?.[id]).map((p) => (p.abbr && abbreviated.has(p.abbr) ? p.abbr : p.label)),
          bodyBold,
          subSizeFor(size),
          cellInnerW
        )
      : [];
  const detailBlockH = (nLines: number, size: number) => tickPtAt(size) + 1.5 + nLines * subLineStep(size);

  /** Height a dish's row needs: its name (and notes), or its tallest detailed cell, whichever is more. */
  const rowHeightAt = (it: BuffetMenuItem, size: number) => {
    const nameLines = Math.min(maxNameLines, nameLinesFor(it, size).length);
    const notes = noteLinesFor(it, size).length;
    const nameH = rowHFor(size, nameLines) + (notes ? notes * noteLineStep(size) + 1.5 : 0);
    const cellLines = Math.max(0, ...DETAILED_ALLERGEN_IDS.map((id) => cellLabelLinesFor(it, id, size).length));
    const cellH = cellLines ? detailBlockH(cellLines, size) + cellPadY * 2 : 0;
    return Math.max(Math.max(22, rowHFor(size, 1)), nameH, cellH);
  };
  const tallestRowAt = (size: number) => Math.max(0, ...items.map((it) => rowHeightAt(it, size)));

  // Shrink until at least the tallest data row fits under the header (pagination handles the rest).
  let headerH = headerHForTilted(headerSize);
  for (let pass = 0; pass < 40; pass++) {
    headerH = headerHForTilted(headerSize);
    if (headerH + tallestRowAt(fontSize) <= tableTop - tableBottom) break;
    fontSize = Math.max(3.4, fontSize * 0.97);
    headerSize = Math.max(3.0, fontSize * 0.82);
  }
  headerSize = Math.min(10.5, headerSize * 1.1);
  headerH = headerHForTilted(headerSize);
  const lineStep = fontSize * 1.12;
  const headerRad = headerAngleFor(headerSize);
  const headerCos = Math.cos(headerRad);
  const headerSin = Math.sin(headerRad);

  const bodyAvail = tableTop - tableBottom - headerH;
  // Each row is only as tall as its own dish name, notes and cereal / nut names need (with room for a
  // tick), so one long name no longer stretches every row and multiplies the page count.
  const rowHeightFor = (it: BuffetMenuItem) => rowHeightAt(it, fontSize);
  const pageChunks: (typeof items)[] = items.length === 0 ? [[]] : [];
  let chunk: typeof items = [];
  let chunkH = 0;
  for (const it of items) {
    const h = rowHeightFor(it);
    if (chunk.length && chunkH + h > bodyAvail + 0.01) {
      pageChunks.push(chunk);
      chunk = [];
      chunkH = 0;
    }
    chunk.push(it);
    chunkH += h;
  }
  if (chunk.length) pageChunks.push(chunk);

  for (let pageIndex = 0; pageIndex < pageChunks.length; pageIndex++) {
    const pageItems = pageChunks[pageIndex]!;
    const n = pageItems.length;
    const page = doc.addPage([W, H]);

    const title =
      pageChunks.length > 1 ? `Allergen Matrix (${pageIndex + 1}/${pageChunks.length})` : "Allergen Matrix";
    const titleW = bodyBold.widthOfTextAtSize(title, titleSize);
    page.drawText(title, { x: (W - titleW) / 2, y: titleY, size: titleSize, font: bodyBold, color: ink });

    let sy = margin + statementH - statementSize;
    for (const ln of statementLines) {
      page.drawText(ln, { x: tableLeft, y: sy, size: statementSize, font: body, color: ink });
      sy -= statementLH;
    }

    if (logoImg) {
      page.drawImage(logoImg, { x: W - margin - logoW, y: H - margin - logoH, width: logoW, height: logoH });
    }

    signOffLabels.forEach((label, i) => {
      const baseline = signOffFirstBaseline - i * signOffStep;
      page.drawText(label, { x: tableLeft, y: baseline, size: signOffSize, font: bodyBold, color: ink });
      const ruleX = tableLeft + signOffLabelW + 6;
      page.drawLine({
        start: { x: ruleX, y: baseline - 2 },
        end: { x: ruleX + signOffRuleW, y: baseline - 2 },
        thickness: 0.6,
        color: lineGray
      });
    });

    const dataTop = tableTop - headerH;
    /** Top edge of each row, plus the bottom edge of the last one. */
    const rowEdges: number[] = [dataTop];
    for (const it of pageItems) rowEdges.push(rowEdges[rowEdges.length - 1]! - rowHeightFor(it));
    const bottomY = rowEdges[n]!;
    const lineT = 0.5;

    const horizYs: number[] = [tableTop, ...rowEdges];
    for (const yH of horizYs) {
      page.drawLine({
        start: { x: tableLeft, y: yH },
        end: { x: tableRight, y: yH },
        thickness: lineT,
        color: lineGray
      });
    }
    const vertXs2: number[] = [tableLeft];
    for (let c = 0; c <= ALLERGENS.length; c++) {
      vertXs2.push(tableLeft + nameColW + c * colW);
    }
    for (const vx of vertXs2) {
      page.drawLine({ start: { x: vx, y: tableTop }, end: { x: vx, y: bottomY }, thickness: lineT, color: lineGray });
    }

    const headerBandMidY = (tableTop + dataTop) / 2;
    const nameHead = "Menu item";
    const headLines = wrapWords(nameHead, bodyBold, headerSize, nameColW - 2);
    const headBlockH = headLines.length * headerSize * 0.88;
    let hy = headerBandMidY + headBlockH / 2 - headerSize * 0.22;
    for (const ln of headLines) {
      const lw = bodyBold.widthOfTextAtSize(ln, headerSize);
      page.drawText(ln, { x: tableLeft + (nameColW - lw) / 2, y: hy, size: headerSize, font: bodyBold, color: ink });
      hy -= headerSize * 0.88;
    }
    /* Labels centre in what's left of the header band below the icons. */
    const labelBandMidY = (tableTop - iconBandH + dataTop) / 2;
    for (let c = 0; c < ALLERGENS.length; c++) {
      const a = ALLERGENS[c]!;
      const colLeft = tableLeft + nameColW + c * colW;
      const icon = allergenIcons[a.id];
      if (icon) {
        page.drawImage(icon, {
          x: colLeft + (colW - iconSize) / 2,
          y: tableTop - iconPadTop - iconSize,
          width: iconSize,
          height: iconSize
        });
      }
      const label = a.shortLabel;
      const w = bodyBold.widthOfTextAtSize(label, headerSize);
      const cap = headerSize * 0.7;
      const cx = colLeft + colW / 2;
      const cy = labelBandMidY;
      /* Centre the label's box on the cell: back off half its length along the baseline, then half the cap
         height along the glyphs' "up" direction (−sin θ, cos θ). */
      const x = cx - (w / 2) * headerCos + (cap / 2) * headerSin;
      const y = cy - (w / 2) * headerSin - (cap / 2) * headerCos;
      page.drawText(label, {
        x,
        y,
        size: headerSize,
        font: bodyBold,
        color: ink,
        rotate: radians(headerRad)
      });
    }

    for (let r = 0; r < n; r++) {
      const it = pageItems[r]!;
      const rowTopY = rowEdges[r]!;
      const rowBotY = rowEdges[r + 1]!;
      const nameLines = nameLinesFor(it, fontSize);
      const showLines = nameLines.slice(0, maxNameLines);
      if (nameLines.length > maxNameLines) {
        // Make it obvious the item name continues rather than silently cutting it off.
        let last = `${showLines[maxNameLines - 1]}…`;
        while (last.length > 1 && body.widthOfTextAtSize(last, fontSize) > nameColW - namePadX * 2) {
          last = `${last.slice(0, -2)}…`;
        }
        showLines[maxNameLines - 1] = last;
      }
      let ny = rowTopY - nameTopToFirstBaseline(fontSize);
      for (const nl of showLines) {
        page.drawText(nl, { x: tableLeft + namePadX, y: ny, size: fontSize, font: body, color: ink });
        ny -= lineStep;
      }
      const noteSize = noteSizeFor(fontSize);
      /* The name's last baseline is `ny + lineStep`; drop below its descenders before the first note. */
      let noteY = ny + lineStep - fontSize * 0.22 - 1.5 - noteSize * 0.95;
      for (const nl of noteLinesFor(it, fontSize)) {
        page.drawText(nl, { x: tableLeft + namePadX, y: noteY, size: noteSize, font: body, color: noteInk });
        noteY -= noteLineStep(fontSize);
      }
      const rowMidY = (rowTopY + rowBotY) / 2;
      const iconPt = tickPtAt(fontSize);
      for (let c = 0; c < ALLERGENS.length; c++) {
        const id = ALLERGENS[c]!.id as AllergenId;
        if (!it.allergens[id]) continue;
        const cellCx = tableLeft + nameColW + (c + 0.5) * colW;
        const subLines = cellLabelLinesFor(it, id, fontSize);
        if (!subLines.length) {
          drawLucideIconStroke(page, lucideCheck, cellCx, rowMidY, iconPt, ink);
          continue;
        }
        /* Tick and its cereal / nut names centre together as one block in the cell. */
        const subSize = subSizeFor(fontSize);
        const blockTop = rowMidY + detailBlockH(subLines.length, fontSize) / 2;
        drawLucideIconStroke(page, lucideCheck, cellCx, blockTop - iconPt / 2, iconPt, ink);
        let sy = blockTop - iconPt - 1.5 - subSize * 0.8;
        for (const sl of subLines) {
          const sw = bodyBold.widthOfTextAtSize(sl, subSize);
          page.drawText(sl, { x: cellCx - sw / 2, y: sy, size: subSize, font: bodyBold, color: ink });
          sy -= subLineStep(fontSize);
        }
      }
    }
  }

  return doc.save();
}

/**
 * Buffet labels tiled on A4 (A6: 2×2 portrait sheet, A7: 4×2 landscape sheet);
 * top 75% logo, title, diet; bottom 25% allergen grid (Lucide Square / SquareCheck),
 * all raised above a blank strip at the foot of the label for the sign holder.
 */
export async function renderBuffetLabelSheetsPdf(
  menu: BuffetMenuState,
  logoBytes: Uint8Array | null,
  size: BuffetLabelSize = "a6"
): Promise<Uint8Array> {
  const { sheetW, sheetH, cols, rows, allergenCols, logoMaxHRatio } = LABEL_SHEET_FORMATS[size];
  const labelW = sheetW / cols;
  const labelH = sheetH / rows;
  const labelsPerSheet = cols * rows;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const { body, bodyBold, bodyItalic } = await loadEmbeddedFonts(doc);
  const items = allItemsInOrderForLabels(menu);

  let logoImg: PDFImage | null = null;
  if (logoBytes && logoBytes.length > 0) {
    try {
      logoImg = await embedImageFromBytes(doc, logoBytes);
    } catch {
      logoImg = null;
    }
  }

  if (items.length === 0) {
    const page = doc.addPage([sheetW, sheetH]);
    const msg = "No menu items to print.";
    const w = body.widthOfTextAtSize(msg, 12);
    page.drawText(msg, { x: (sheetW - w) / 2, y: sheetH - mmToPt(40), size: 12, font: body, color: ink });
    return doc.save();
  }

  for (let i = 0; i < items.length; i += labelsPerSheet) {
    const page = doc.addPage([sheetW, sheetH]);
    const batch = items.slice(i, i + labelsPerSheet);
    for (let s = 0; s < batch.length; s++) {
      const it = batch[s]!;
      /* Fill left-to-right, top-to-bottom. */
      const gx = s % cols;
      const gy = rows - 1 - Math.floor(s / cols);
      const x0 = gx * labelW;
      const y0 = gy * labelH;
      const pad = mmToPt(2.5);
      const borderInset = mmToPt(1.5);
      const innerW = labelW - pad * 2;
      const innerTop = y0 + labelH - pad;
      const innerBot = y0 + pad + mmToPt(LABEL_HOLDER_CLEARANCE_MM);
      const innerH = innerTop - innerBot;
      const allergenH = innerH * 0.25;
      const mainBandBottom = innerBot + allergenH;
      const mainH = innerTop - mainBandBottom;

      page.drawRectangle({
        x: x0 + borderInset,
        y: y0 + borderInset,
        width: labelW - 2 * borderInset,
        height: labelH - 2 * borderInset,
        borderColor: rgb(0.25, 0.32, 0.42),
        borderWidth: 1
      });

      let cursorY = innerTop;
      if (logoImg) {
        const maxW = innerW;
        const maxH = Math.min(labelH * logoMaxHRatio, mainH * 0.5);
        const r = Math.min(maxW / logoImg.width, maxH / logoImg.height, 1);
        const lw = logoImg.width * r;
        const lh = logoImg.height * r;
        page.drawImage(logoImg, { x: x0 + (labelW - lw) / 2, y: cursorY - lh, width: lw, height: lh });
        cursorY -= lh + mmToPt(2);
      }
      const title = it.title.trim() || "Item";
      const dietLine = it.vegan ? "Vegan" : it.vegetarian ? "Vegetarian" : null;
      const nAllergen = ALLERGENS.length;
      const gridCols = allergenCols;
      const gridRows = Math.ceil(nAllergen / gridCols);
      const colGap = mmToPt(0.35);
      const wCol = (innerW - (gridCols - 1) * colGap) / gridCols;

      const titleGapDiet = mmToPt(2.6);
      const availForTitle = cursorY - mainBandBottom - titleGapDiet;
      let titleSize = 30;
      let titleLines: string[] = [];
      const titleToDietGapH = dietLine ? mmToPt(1.6) : 0;
      for (let t = 0; t < 200 && titleSize >= 6.5; t++) {
        titleLines = wrapWords(title, bodyBold, titleSize, innerW);
        const titleBlockH = titleLines.length * titleSize * 1.1;
        const dietSize = Math.max(8, titleSize * 0.45);
        const dietH = dietLine ? titleToDietGapH + dietSize * 1.22 : 0;
        /* wrapWords never splits a word, so a single long word can still be wider than the label. */
        const fitsWidth =
          titleLines.every((l) => bodyBold.widthOfTextAtSize(l, titleSize) <= innerW) &&
          (!dietLine || bodyItalic.widthOfTextAtSize(dietLine, dietSize) <= innerW);
        if (fitsWidth && titleBlockH + dietH <= availForTitle) break;
        titleSize -= 0.5;
      }

      for (const line of titleLines) {
        cursorY -= titleSize * 1.1;
        const tw = bodyBold.widthOfTextAtSize(line, titleSize);
        page.drawText(line, { x: x0 + (labelW - tw) / 2, y: cursorY, size: titleSize, font: bodyBold, color: ink });
      }
      if (dietLine) {
        cursorY -= titleToDietGapH;
        const dietSize = Math.max(8, titleSize * 0.45);
        cursorY -= dietSize * 1.22;
        const dw = bodyItalic.widthOfTextAtSize(dietLine, dietSize);
        page.drawText(dietLine, { x: x0 + (labelW - dw) / 2, y: cursorY, size: dietSize, font: bodyItalic, color: ink });
      }

      const zonePad = mmToPt(1.2);
      const zoneTopY = mainBandBottom - zonePad;
      const zoneBotY = innerBot + zonePad;
      const useH = Math.max(0, zoneTopY - zoneBotY);
      const cellH = useH / Math.max(1, gridRows);
      const tfs = Math.min(9, Math.max(6.2, cellH * 0.62));
      const boxS = cellH * 0.85;
      for (let row = 0; row < gridRows; row++) {
        for (let col = 0; col < gridCols; col++) {
          const k = row * gridCols + col;
          if (k >= nAllergen) break;
          const a = ALLERGENS[k]!;
          const yRowTop = zoneTopY - row * cellH;
          const yMid = yRowTop - cellH * 0.5;
          const lab = a.shortLabel;
          const colX0 = x0 + pad + col * (wCol + colGap);
          const textGap = 0.75;
          const startX = colX0;
          const isOn = it.allergens[a.id as AllergenId];
          const iconCx = startX + boxS * 0.5;
          drawLucideIconStroke(page, isOn ? lucideSquareCheck : lucideSquare, iconCx, yMid, boxS, ink);
          const textBase = yMid - tfs * 0.32;
          page.drawText(lab, { x: startX + boxS + textGap, y: textBase, size: tfs, font: body, color: ink });
        }
      }
    }
  }

  return doc.save();
}

export type BuffetPdfKind = "display" | "matrix" | "labelsA6" | "labelsA7";

/** Renders the requested documents only (all four when `only` is omitted). */
export async function renderAllBuffetPdfs(
  menu: BuffetMenuState,
  logo: { bytes: Uint8Array; contentType?: string } | null,
  options: { allergenStatement?: string; displayBackground: { bytes: Uint8Array; margins: PosterMargins }; only?: BuffetPdfKind[] }
): Promise<Partial<Record<BuffetPdfKind, Uint8Array>>> {
  const wanted = options.only ?? (["display", "matrix", "labelsA6", "labelsA7"] as BuffetPdfKind[]);
  const render: Record<BuffetPdfKind, () => Promise<Uint8Array>> = {
    display: () => renderBuffetDisplayMenuPdf(menu, options.displayBackground),
    matrix: () => renderBuffetAllergenMatrixPdf(menu, logo?.bytes ?? null, options.allergenStatement ?? ""),
    labelsA6: () => renderBuffetLabelSheetsPdf(menu, logo?.bytes ?? null, "a6"),
    labelsA7: () => renderBuffetLabelSheetsPdf(menu, logo?.bytes ?? null, "a7")
  };
  const entries = await Promise.all(wanted.map(async (kind) => [kind, await render[kind]()] as const));
  return Object.fromEntries(entries);
}
