import { readFile } from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, type PDFFont, rgb } from "pdf-lib";
import { fitTextToFont } from "@/lib/pdf/fontText";
import { type PosterMargins, posterClearBox } from "@/lib/displayBackgrounds/margins";
import { embedRasterBytes } from "@/lib/pdf/imageFormat";
import type { PrintableBarMenu, PrintableBarSection } from "@/types/barMenu";

function mmToPt(mm: number): number {
  return (mm * 72) / 25.4;
}

const LIB_FONTS = path.join(process.cwd(), "lib", "fonts");
const PAGE_W = mmToPt(210);
const PAGE_H = mmToPt(297);

/** Kept between the menu and the top and bottom of the poster's clear area. */
const BAND_INSET_Y = mmToPt(6);
/** Kept between the menu and the sides of the clear area (14 mm from the page edge on the default poster). */
const BAND_INSET_X = mmToPt(2);

/** One column is kept to a comfortable reading width rather than the full page. */
const SINGLE_COLUMN_MAX_W = mmToPt(150);
const COLUMN_GAP = mmToPt(10);

/** Where the menu may print: the poster's clear area less a little breathing room. */
type Band = { left: number; width: number; bottom: number; top: number };

function bandFor(margins: PosterMargins): Band {
  const clear = posterClearBox(margins, PAGE_W, PAGE_H);
  return {
    left: clear.x + BAND_INSET_X,
    width: clear.width - 2 * BAND_INSET_X,
    bottom: clear.y + BAND_INSET_Y,
    top: clear.y + clear.height - BAND_INSET_Y
  };
}

const MAX_PT = 14;
/** Below this the menu goes to two columns if that reads larger. */
const COMFORTABLE_PT = 9.5;
/** Smallest size ever printed; a menu that won't fit at this size is refused rather than run onto a second page. */
export const BAR_MENU_MIN_PT = 6.5;
/** Printed below this, the download carries a warning. */
const SMALL_PT = 8;

const LINE_HEIGHT = 1.42;
const SECTION_GAP = 0.85; /* × line height, between sections */
const BASELINE_FROM_TOP = 1.02; /* × size */

type Fonts = { regular: PDFFont; bold: PDFFont; italic: PDFFont; title: PDFFont };

export class BarMenuTooLongError extends Error {
  constructor() {
    super("This menu is too long to fit on one A4 page. Untick some products or switch off a portion column.");
  }
}

function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const trial = current ? `${current} ${word}` : word;
    if (!current || font.widthOfTextAtSize(trial, size) <= maxWidth) current = trial;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

type Row = { nameLines: string[]; cells: Array<string | null>; bold: boolean };
type SectionLayout = { rows: Row[]; height: number };
type ColumnLayout = { sections: SectionLayout[]; height: number; priceW: number; nameW: number };

/** Width every price column gets at `size`: room for the widest heading or price, plus a gap. */
function priceColumnWidth(sections: PrintableBarSection[], size: number, fonts: Fonts): number {
  let widest = 0;
  for (const section of sections) {
    for (const column of section.columns) widest = Math.max(widest, fonts.bold.widthOfTextAtSize(column, size));
    for (const row of section.rows) {
      for (const price of row.prices) if (price) widest = Math.max(widest, fonts.regular.widthOfTextAtSize(price, size));
    }
  }
  return widest + size * 1.6;
}

/** Lays out one column of sections at `size` in `width`, or null if the price columns leave no room for names. */
function layoutColumn(sections: PrintableBarSection[], size: number, width: number, fonts: Fonts): ColumnLayout | null {
  const lineH = size * LINE_HEIGHT;
  const maxColumns = Math.max(1, ...sections.map((s) => s.columns.length));
  const priceW = priceColumnWidth(sections, size, fonts);
  const nameW = width - maxColumns * priceW;
  if (nameW < width * 0.34) return null;
  const nameMax = nameW - size;
  let height = 0;
  const laid = sections.map((section, i) => {
    const rows: Row[] = [
      { nameLines: wrap(section.title, fonts.bold, size, nameMax), cells: section.columns, bold: true },
      ...section.rows.map((row) => ({ nameLines: wrap(row.name, fonts.regular, size, nameMax), cells: row.prices, bold: false }))
    ];
    const sectionH = rows.reduce((h, row) => h + row.nameLines.length * lineH, 0);
    height += (i ? lineH * SECTION_GAP : 0) + sectionH;
    return { rows, height: sectionH };
  });
  return { sections: laid, height, priceW, nameW };
}

type Plan = {
  size: number;
  columns: Array<{ x: number; width: number; layout: ColumnLayout }>;
  headingLines: string[];
  headingSize: number;
  footLines: string[];
  footSize: number;
  bodyTop: number;
  bodyH: number;
};

/** Heading and footer take their share of the band first; what's left holds the price list. */
function frame(menu: PrintableBarMenu, size: number, fonts: Fonts, band: Band) {
  const headingSize = size * 1.9;
  const footSize = Math.max(BAR_MENU_MIN_PT, size * 0.85);
  const fullW = band.width;
  const headingLines = menu.heading ? wrap(menu.heading, fonts.title, headingSize, fullW) : [];
  const footLines = menu.footerNote ? wrap(menu.footerNote, fonts.italic, footSize, Math.min(fullW, SINGLE_COLUMN_MAX_W)) : [];
  const headingH = headingLines.length ? headingLines.length * headingSize * 1.2 + size * 1.6 : 0;
  const footH = footLines.length ? footLines.length * footSize * 1.35 + size * 1.4 : 0;
  return { headingLines, headingSize, footLines, footSize, bodyTop: band.top - headingH, bodyH: band.top - band.bottom - headingH - footH };
}

function planOneColumn(menu: PrintableBarMenu, size: number, fonts: Fonts, band: Band): Plan | null {
  const f = frame(menu, size, fonts, band);
  const width = Math.min(SINGLE_COLUMN_MAX_W, band.width);
  const layout = layoutColumn(menu.sections, size, width, fonts);
  if (!layout || layout.height > f.bodyH) return null;
  return { size, ...f, columns: [{ x: band.left + (band.width - width) / 2, width, layout }] };
}

/** Two columns, splitting between whole sections where the taller side is shortest. */
function planTwoColumns(menu: PrintableBarMenu, size: number, fonts: Fonts, band: Band): Plan | null {
  if (menu.sections.length < 2) return null;
  const f = frame(menu, size, fonts, band);
  const width = (band.width - COLUMN_GAP) / 2;
  let best: Plan | null = null;
  let bestTallest = Infinity;
  for (let split = 1; split < menu.sections.length; split++) {
    const left = layoutColumn(menu.sections.slice(0, split), size, width, fonts);
    const right = layoutColumn(menu.sections.slice(split), size, width, fonts);
    if (!left || !right) continue;
    const tallest = Math.max(left.height, right.height);
    if (tallest > f.bodyH || tallest >= bestTallest) continue;
    bestTallest = tallest;
    best = {
      size,
      ...f,
      columns: [
        { x: band.left, width, layout: left },
        { x: band.left + width + COLUMN_GAP, width, layout: right }
      ]
    };
  }
  return best;
}

/** Largest size (to 0.1pt) at which `plan` succeeds, or null if it fails even at the minimum. */
function largest(planAt: (size: number) => Plan | null): Plan | null {
  const top = planAt(MAX_PT);
  if (top) return top;
  let lo = BAR_MENU_MIN_PT;
  let best = planAt(lo);
  if (!best) return null;
  let hi = MAX_PT;
  while (hi - lo > 0.1) {
    const mid = (lo + hi) / 2;
    const plan = planAt(mid);
    if (plan) {
      lo = mid;
      best = plan;
    } else hi = mid;
  }
  return best;
}

async function loadFonts(doc: PDFDocument): Promise<Fonts> {
  const read = (file: string) => readFile(path.join(LIB_FONTS, file));
  const [regular, bold, italic, title] = await Promise.all([
    read("OpenSans-Regular.ttf"),
    read("OpenSans-Bold.ttf"),
    read("OpenSans-Italic.ttf"),
    read("Sora-SemiBold.ttf")
  ]);
  const embed = (bytes: Uint8Array) => doc.embedFont(bytes, { subset: true });
  return {
    regular: await embed(regular),
    bold: await embed(bold),
    italic: await embed(italic),
    title: await embed(title)
  };
}

/** Swaps characters a font lacks for close equivalents, everywhere in the menu. */
function fitMenuToFonts(menu: PrintableBarMenu, fonts: Fonts): PrintableBarMenu {
  return {
    heading: fitTextToFont(menu.heading, fonts.title),
    footerNote: fitTextToFont(menu.footerNote, fonts.italic),
    sections: menu.sections.map((section) => ({
      title: fitTextToFont(section.title, fonts.bold),
      columns: section.columns.map((c) => fitTextToFont(c, fonts.bold)),
      rows: section.rows.map((row) => ({
        name: fitTextToFont(row.name, fonts.regular),
        prices: row.prices.map((p) => (p === null ? null : fitTextToFont(p, fonts.regular)))
      }))
    }))
  };
}

/**
 * One A4 portrait bar menu on a display-menu background. Category headings and portion names print bold with
 * prices in aligned columns underneath, as large as fits the poster's clear band. Long menus move to two columns;
 * a menu that would still need a second page is refused.
 */
export async function renderBarMenuPdf(
  input: PrintableBarMenu,
  poster: { bytes: Uint8Array; margins: PosterMargins }
): Promise<{ bytes: Uint8Array; warnings: string[]; size: number }> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const fonts = await loadFonts(doc);
  const menu = fitMenuToFonts(input, fonts);
  const background = await embedRasterBytes(doc, poster.bytes);
  const band = bandFor(poster.margins);
  if (!background) throw new Error("The menu background is not a PNG or JPEG image.");

  const one = largest((size) => planOneColumn(menu, size, fonts, band));
  let plan = one;
  if (!one || one.size < COMFORTABLE_PT) {
    const two = largest((size) => planTwoColumns(menu, size, fonts, band));
    if (two && (!one || two.size > one.size + 0.3)) plan = two;
  }
  if (!plan) throw new BarMenuTooLongError();

  const page = doc.addPage([PAGE_W, PAGE_H]);
  page.drawImage(background, { x: 0, y: 0, width: PAGE_W, height: PAGE_H });
  const ink = rgb(0, 0, 0);
  const { size } = plan;
  const lineH = size * LINE_HEIGHT;

  /* Heading at the top of the band; list centred in what's left; footer note at the foot. */
  let y = band.top;
  const centreX = band.left + band.width / 2;
  for (const line of plan.headingLines) {
    const w = fonts.title.widthOfTextAtSize(line, plan.headingSize);
    page.drawText(line, { x: centreX - w / 2, y: y - plan.headingSize * 0.95, size: plan.headingSize, font: fonts.title, color: ink });
    y -= plan.headingSize * 1.2;
  }
  const tallest = Math.max(...plan.columns.map((c) => c.layout.height));
  const listTop = plan.bodyTop - (plan.bodyH - tallest) / 2;

  for (const column of plan.columns) {
    const { layout } = column;
    /* Price columns sit at the right of the column, so names get every spare point. */
    const pricesLeft = column.x + layout.nameW;
    let top = listTop;
    layout.sections.forEach((section, si) => {
      if (si) top -= lineH * SECTION_GAP;
      for (const row of section.rows) {
        const font = row.bold ? fonts.bold : fonts.regular;
        row.nameLines.forEach((line, li) => {
          page.drawText(line, { x: column.x, y: top - li * lineH - size * BASELINE_FROM_TOP, size, font, color: ink });
        });
        row.cells.forEach((cell, ci) => {
          if (!cell) return;
          page.drawText(cell, { x: pricesLeft + ci * layout.priceW, y: top - size * BASELINE_FROM_TOP, size, font, color: ink });
        });
        top -= row.nameLines.length * lineH;
      }
    });
  }

  let footY = band.bottom + (plan.footLines.length - 1) * plan.footSize * 1.35;
  for (const line of plan.footLines) {
    const w = fonts.italic.widthOfTextAtSize(line, plan.footSize);
    page.drawText(line, { x: centreX - w / 2, y: footY, size: plan.footSize, font: fonts.italic, color: ink });
    footY -= plan.footSize * 1.35;
  }

  const warnings: string[] = [];
  if (size < SMALL_PT) {
    warnings.push(
      `The menu only fits at ${size.toFixed(1)}pt, which is small to read across a bar. Consider unticking a few products.`
    );
  }
  return { bytes: await doc.save(), warnings, size };
}
