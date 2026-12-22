/**
 * The function sheet: an A4 print-out of everything the team needs on the day. The event's details and
 * team at the top, then the running order, the written sections, numbers and dietary needs, menus, and
 * the venue's details, with each linked floorplan's own pages after.
 *
 * Laid out as a list of rows, then paginated: a row never splits, a heading stays with what follows it,
 * and a table that runs onto the next page repeats its header row.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, type PDFFont, type PDFPage, rgb } from "pdf-lib";
import { formatDietaryDishes } from "@/lib/docs/kitchenSummary";
import { writtenDate } from "@/lib/events/date";
import type { FunctionSheetData } from "@/lib/events/functionSheet";
import { fitTextToFont, titleFontFor } from "@/lib/pdf/fontText";
import type { VenueField, VenueRoom } from "@/types";
import { FUNCTION_SHEET_NOTES, type RunningOrderItem } from "@/types/events";

const mm = (v: number) => (v * 72) / 25.4;
const PAGE_W = mm(210);
const PAGE_H = mm(297);
const MARGIN_X = mm(12);
const MARGIN_TOP = mm(11);
const FOOTER_H = mm(10);
const CONTENT_W = PAGE_W - MARGIN_X * 2;
const CONTENT_BOTTOM = FOOTER_H + mm(3);

type Rgb = ReturnType<typeof rgb>;
const hex = (h: string): Rgb => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const C = {
  ink: hex("#1a2430"),
  muted: hex("#56677a"),
  faint: hex("#8a97a6"),
  accent: hex("#1d4ed8"),
  accentSoft: hex("#e8eefc"),
  rule: hex("#c5d0dc"),
  zebra: hex("#f3f5f9"),
  white: rgb(1, 1, 1)
};

const BODY = 9;
const LH = BODY * 1.3;
const SMALL = 7.5;
const PAD_Y = 3;
const PAD_X = 4;

type Fonts = { regular: PDFFont; bold: PDFFont; italic: PDFFont; title: PDFFont };

interface Row {
  h: number;
  /** Space above, dropped at the top of a page. */
  gap: number;
  /** Kept on the same page as the next row (headings). */
  keep?: boolean;
  /** Drawn first when this row starts a page (a table's header). */
  header?: Row;
  draw: (page: PDFPage, top: number) => void;
}

/** Lines of `text` no wider than `width`; a word too long for a line is broken. Blank lines are kept. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      line = "";
      let rest = word;
      while (font.widthOfTextAtSize(rest, size) > width && rest.length > 1) {
        let n = rest.length - 1;
        while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > width) n--;
        out.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
    }
    out.push(line);
  }
  while (out.length > 1 && !out[out.length - 1]) out.pop();
  return out;
}

class Sheet {
  rows: Row[] = [];
  constructor(private fonts: Fonts) {}

  private text(s: string, font: PDFFont) {
    return fitTextToFont(s, font);
  }

  heading(title: string) {
    const { bold } = this.fonts;
    const lines = wrap(this.text(title, bold).toUpperCase(), bold, 9.5, CONTENT_W);
    const extra = (lines.length - 1) * 12;
    this.rows.push({
      h: 16 + extra,
      gap: 12,
      keep: true,
      draw: (page, top) => {
        lines.forEach((l, n) => page.drawText(l, { x: MARGIN_X, y: top - 11 - n * 12, size: 9.5, font: bold, color: C.accent }));
        page.drawLine({ start: { x: MARGIN_X, y: top - 15 - extra }, end: { x: MARGIN_X + CONTENT_W, y: top - 15 - extra }, thickness: 0.8, color: C.accent });
      }
    });
  }

  subheading(title: string, detail?: string) {
    const { bold, regular } = this.fonts;
    const size = BODY + 0.5;
    const lines = wrap(this.text(title, bold), bold, size, CONTENT_W);
    const d = detail ? this.text(detail, regular) : "";
    // The detail follows the title, or goes under it when there isn't room.
    const lastW = bold.widthOfTextAtSize(lines[lines.length - 1], size) + 6;
    const under = Boolean(d) && lastW + regular.widthOfTextAtSize(d, BODY) > CONTENT_W;
    this.rows.push({
      h: (lines.length + (under ? 1 : 0)) * LH + 4,
      gap: 6,
      keep: true,
      draw: (page, top) => {
        lines.forEach((l, n) => page.drawText(l, { x: MARGIN_X, y: top - BODY - 1 - n * LH, size, font: bold, color: C.ink }));
        if (d) page.drawText(d, { x: under ? MARGIN_X : MARGIN_X + lastW, y: top - BODY - 1 - (under ? lines.length : lines.length - 1) * LH, size: BODY, font: regular, color: C.muted });
      }
    });
  }

  paragraph(body: string, opts: { italic?: boolean; muted?: boolean; gap?: number } = {}) {
    const font = opts.italic ? this.fonts.italic : this.fonts.regular;
    // One row per line, so a long note can run onto the next page.
    wrap(this.text(body, font), font, BODY, CONTENT_W).forEach((line, i) =>
      this.rows.push({
        h: LH,
        gap: i === 0 ? (opts.gap ?? 2) : 0,
        draw: (page, top) => page.drawText(line, { x: MARGIN_X, y: top - BODY, size: BODY, font, color: opts.muted ? C.muted : C.ink })
      })
    );
  }

  /** Label and value pairs, `columns` to a row. */
  pairs(items: Array<[string, string]>, columns = 2) {
    const { bold, regular } = this.fonts;
    const colW = (CONTENT_W - (columns - 1) * mm(6)) / columns;
    const labelW = Math.min(mm(32), colW * 0.4);
    for (let i = 0; i < items.length; i += columns) {
      const cells = items.slice(i, i + columns).map(([label, value]) => ({
        label: wrap(this.text(label, bold), bold, SMALL + 0.5, labelW - 4),
        value: wrap(this.text(value, regular), regular, BODY, colW - labelW)
      }));
      const lines = Math.max(...cells.map((c) => Math.max(c.value.length, c.label.length)));
      this.rows.push({
        h: lines * LH + 3,
        gap: i === 0 ? 2 : 0,
        draw: (page, top) => {
          cells.forEach((cell, c) => {
            const x = MARGIN_X + c * (colW + mm(6));
            cell.label.forEach((l, n) => page.drawText(l, { x, y: top - BODY - n * LH, size: SMALL + 0.5, font: bold, color: C.muted }));
            cell.value.forEach((l, n) => page.drawText(l, { x: x + labelW, y: top - BODY - n * LH, size: BODY, font: regular, color: C.ink }));
          });
        }
      });
    }
  }

  /**
   * A table. Widths are fractions of the page width (one may be 0: it takes what's left). A `{ group }`
   * row prints as a bold heading across the table.
   */
  table(columns: Array<{ title: string; w: number; align?: "right" }>, rows: Array<string[] | { group: string }>) {
    if (!rows.length) return;
    const { bold, regular } = this.fonts;
    const fixed = columns.reduce((sum, c) => sum + c.w, 0);
    const widths = columns.map((c) => (c.w ? c.w * CONTENT_W : Math.max(CONTENT_W * (1 - fixed), mm(20))));
    const xs = widths.map((_, i) => MARGIN_X + widths.slice(0, i).reduce((a, b) => a + b, 0));
    const cellLines = (s: string, font: PDFFont, i: number) => wrap(this.text(s, font), font, BODY, widths[i] - PAD_X * 2);
    const drawCells = (page: PDFPage, top: number, cells: string[][], font: PDFFont, color: Rgb) =>
      cells.forEach((lines, i) =>
        lines.forEach((l, n) => {
          const x = columns[i].align === "right" ? xs[i] + widths[i] - PAD_X - font.widthOfTextAtSize(l, BODY) : xs[i] + PAD_X;
          page.drawText(l, { x, y: top - PAD_Y - BODY + 1 - n * LH, size: BODY, font, color });
        })
      );

    const headCells = columns.map((c, i) => cellLines(c.title, bold, i));
    const headH = Math.max(...headCells.map((l) => l.length)) * LH + PAD_Y * 2;
    const header: Row = {
      h: headH,
      gap: 0,
      draw: (page, top) => {
        page.drawRectangle({ x: MARGIN_X, y: top - headH, width: CONTENT_W, height: headH, color: C.accentSoft });
        drawCells(page, top, headCells, bold, C.ink);
      }
    };
    this.rows.push({ ...header, gap: 4, keep: true });
    rows.forEach((row, r) => {
      if (!Array.isArray(row)) {
        const lines = wrap(this.text(row.group, bold), bold, BODY, CONTENT_W - PAD_X * 2);
        const h = lines.length * LH + PAD_Y * 2;
        this.rows.push({
          h,
          gap: 0,
          keep: true,
          header,
          draw: (page, top) => {
            lines.forEach((l, n) => page.drawText(l, { x: MARGIN_X + PAD_X, y: top - PAD_Y - BODY + 1 - n * LH, size: BODY, font: bold, color: C.ink }));
            page.drawLine({ start: { x: MARGIN_X, y: top - h }, end: { x: MARGIN_X + CONTENT_W, y: top - h }, thickness: 0.4, color: C.rule });
          }
        });
        return;
      }
      const cells = row.map((s, i) => cellLines(s, regular, i));
      const h = Math.max(...cells.map((l) => l.length)) * LH + PAD_Y * 2;
      this.rows.push({
        h,
        gap: 0,
        header,
        draw: (page, top) => {
          if (r % 2 === 1) page.drawRectangle({ x: MARGIN_X, y: top - h, width: CONTENT_W, height: h, color: C.zebra });
          drawCells(page, top, cells, regular, C.ink);
        }
      });
    });
  }
}

function paginate(rows: Row[], firstTop: number, nextTop: number): Array<Array<{ row: Row; top: number }>> {
  const pages: Array<Array<{ row: Row; top: number }>> = [[]];
  let top = firstTop;
  const fits = (h: number) => top - h >= CONTENT_BOTTOM;
  rows.forEach((row, i) => {
    let page = pages[pages.length - 1];
    // A heading needs room for itself and the first thing under it.
    let need = row.gap + row.h;
    for (let j = i; rows[j]?.keep && rows[j + 1]; j++) need += rows[j + 1].gap + rows[j + 1].h;
    if (page.length && !fits(Math.min(need, firstTop - CONTENT_BOTTOM))) {
      page = [];
      pages.push(page);
      top = nextTop;
      if (row.header && row.header !== row) {
        page.push({ row: row.header, top });
        top -= row.header.h;
      }
    } else if (page.length) {
      top -= row.gap;
    }
    page.push({ row, top });
    top -= row.h;
  });
  return pages.filter((p) => p.length);
}

async function loadFonts(pdf: PDFDocument): Promise<Fonts> {
  const dir = path.join(process.cwd(), "lib", "fonts");
  const read = (file: string) => readFile(path.join(dir, file));
  const [regular, bold, italic, title] = await Promise.all([
    read("OpenSans-Regular.ttf"),
    read("OpenSans-Bold.ttf"),
    read("OpenSans-Italic.ttf"),
    read("Sora-SemiBold.ttf")
  ]);
  // Keep `subset: true`: embedded whole, pdf-lib writes no width for Sora's ligatures.
  const embed = (bytes: Uint8Array) => pdf.embedFont(bytes, { subset: true });
  return { regular: await embed(regular), bold: await embed(bold), italic: await embed(italic), title: await embed(title) };
}

const timeText = (item: RunningOrderItem) => (item.time && item.endTime ? `${item.time}–${item.endTime}` : (item.time ?? (item.endTime ? `until ${item.endTime}` : "")));

/** Running order lines grouped by day: lines with no day first, then each day in date order. */
export function runningOrderByDay(items: RunningOrderItem[]): Array<{ day?: string; items: RunningOrderItem[] }> {
  const days = [...new Set(items.map((i) => i.day ?? ""))].sort();
  return days.map((day) => ({ day: day || undefined, items: items.filter((i) => (i.day ?? "") === day) }));
}

const filledFields = (fields: VenueField[]) => fields.filter((f) => f.label.trim() || f.value.trim()).map((f): [string, string] => [f.label.trim(), f.value.trim()]);

export async function renderFunctionSheetPdf(data: FunctionSheetData, printedAt = new Date()): Promise<Uint8Array> {
  const { event, venue, rooms } = data;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`${event.name} – function sheet`);
  pdf.setCreator("Event Collateral");
  const fonts = await loadFonts(pdf);
  const s = new Sheet(fonts);
  const roomName = (id?: string) => (id ? (rooms.find((r) => r.id === id || r.formerIds?.includes(id))?.name ?? "") : "");

  // Key facts.
  const date = event.dateText?.trim() || writtenDate(event.date, event.endDate);
  const guests = data.numbers.reduce((sum, n) => sum + n.guests, 0);
  const facts: Array<[string, string]> = [
    ["Date", date],
    ["Event number", event.number ?? ""],
    ["Client", event.clientName ?? ""],
    ["Venue", venue?.name ?? ""],
    ["Rooms", rooms.map((r) => r.name).join(", ")],
    ["Guests", guests ? `${guests}${data.numbers.length > 1 ? ` (${data.numbers.length} guest lists)` : ""}` : ""]
  ];
  s.pairs(facts.filter(([, v]) => v));

  const team = event.team.filter((m) => m.role || m.name);
  if (team.length) {
    s.heading("Team on the day");
    s.pairs(team.map((m) => [m.role || "Team", m.name]));
  }

  const order = event.runningOrder.filter((i) => i.what || i.time || i.endTime || i.notes);
  if (order.length) {
    s.heading("Running order");
    const where = order.some((i) => roomName(i.roomId));
    const notes = order.some((i) => i.notes);
    const columns = [
      { title: "Time", w: 0.15 },
      { title: "What", w: 0 },
      ...(where ? [{ title: "Where", w: 0.18 }] : []),
      ...(notes ? [{ title: "Notes", w: 0.32 }] : [])
    ];
    const groups = runningOrderByDay(order);
    const rows: Array<string[] | { group: string }> = [];
    for (const group of groups) {
      if (groups.length > 1 || group.day) rows.push({ group: group.day ? writtenDate(group.day) : "Any day" });
      for (const item of group.items) {
        rows.push([timeText(item), item.what, ...(where ? [roomName(item.roomId)] : []), ...(notes ? [item.notes ?? ""] : [])]);
      }
    }
    s.table(columns, rows);
  }

  for (const { key, title } of FUNCTION_SHEET_NOTES) {
    const text = event[key]?.trim();
    if (!text) continue;
    s.heading(title);
    s.paragraph(text);
  }

  if (data.numbers.length) {
    s.heading("Numbers and dietary requirements");
    for (const n of data.numbers) {
      const dietary = n.dietaryGuests.length;
      s.subheading(n.name, `${n.guests} guest${n.guests === 1 ? "" : "s"} · ${n.tables} table${n.tables === 1 ? "" : "s"} · ${dietary} with dietary requirements`);
      const courseRows = n.summary.courses.flatMap((course) =>
        course.dishes.map((d, i) => [i === 0 ? course.courseLabel : "", d.dish, String(d.total), d.dietary ? String(d.dietary) : ""])
      );
      s.table(
        [
          { title: "Course", w: 0.16 },
          { title: "Dish", w: 0 },
          { title: "Portions", w: 0.12, align: "right" },
          { title: "For dietary", w: 0.14, align: "right" }
        ],
        courseRows
      );
      if (n.summary.dietaryGroups.length) {
        s.table(
          [
            { title: "Requirement", w: 0.3 },
            { title: "Guests", w: 0.1, align: "right" },
            { title: "Eating", w: 0 },
            { title: "Tables", w: 0.2 }
          ],
          n.summary.dietaryGroups.map((g) => [
            g.requirement,
            String(g.pax),
            n.summary.courses.map((c) => formatDietaryDishes(g.courses[c.course], g.pax)).filter(Boolean).join(" / "),
            g.tables.join(", ")
          ])
        );
        s.table(
          [
            { title: "Guest", w: 0.34 },
            { title: "Table", w: 0.16 },
            { title: "Requirements", w: 0 }
          ],
          n.dietaryGuests.map((g) => [g.name, g.table, g.requirement])
        );
      }
    }
  }

  for (const menu of data.buffetMenus) {
    s.heading(data.buffetMenus.length > 1 ? `Buffet menu: ${menu.name}` : "Buffet menu");
    if (!menu.lines.length) s.paragraph("Nothing is on this menu.", { italic: true, muted: true });
    s.table(
      [
        { title: "Dish", w: 0 },
        { title: "V / VE", w: 0.09 },
        { title: "Allergens", w: 0.42 }
      ],
      menu.lines.map((l) => (l.kind === "category" ? { group: l.title } : [l.title, l.suitable, l.allergens || "None listed"]))
    );
  }

  for (const { name, menu } of data.barMenus) {
    s.heading(data.barMenus.length > 1 ? `Bar menu: ${name}` : "Bar menu");
    if (!menu.sections.length) s.paragraph("Nothing is on this menu.", { italic: true, muted: true });
    for (const section of menu.sections) {
      const w = Math.min(0.13, 0.5 / Math.max(section.columns.length, 1));
      s.table(
        [{ title: section.title || "Products", w: 0 }, ...section.columns.map((title) => ({ title, w, align: "right" as const }))],
        section.rows.map((r) => [r.name, ...r.prices.map((p) => p ?? "–")])
      );
    }
    if (menu.footerNote) s.paragraph(menu.footerNote, { italic: true, muted: true, gap: 4 });
  }

  if (venue) {
    const details: Array<[string, string]> = [
      ["Address", venue.address?.trim() ?? ""],
      ["Phone", venue.phone?.trim() ?? ""],
      ["Email", venue.email?.trim() ?? ""]
    ];
    const venueRows = [...details.filter(([, v]) => v), ...filledFields(venue.fields)];
    const roomsWithDetails = rooms.filter((r: VenueRoom) => r.notes?.trim() || filledFields(r.fields).length);
    if (venueRows.length || venue.notes?.trim() || roomsWithDetails.length) {
      s.heading(`Venue: ${venue.name}`);
      if (venueRows.length) s.pairs(venueRows);
      if (venue.notes?.trim()) s.paragraph(venue.notes.trim(), { gap: 4 });
      for (const room of roomsWithDetails) {
        s.subheading(room.name);
        const fields = filledFields(room.fields);
        if (fields.length) s.pairs(fields);
        if (room.notes?.trim()) s.paragraph(room.notes.trim(), { gap: 2 });
      }
    }
  }

  if (data.floorplans.length) {
    s.heading(data.floorplans.length === 1 ? "Floorplan" : "Floorplans");
    s.paragraph(`On the following pages: ${data.floorplans.map((f) => f.name).join(", ")}.`, { muted: true });
  }
  if (data.missing.length) {
    s.heading("Not included");
    s.paragraph(`These are linked to the event but couldn't be found, so they may have been deleted: ${data.missing.join(", ")}.`, { italic: true, muted: true });
  }
  if (s.rows.length === 0) s.paragraph("Nothing to print yet: add a running order or link some documents.", { italic: true, muted: true });

  // First-page header: what and when, big enough to find on a clipboard.
  const titleFont = titleFontFor([event.name], fonts.title, fonts.bold);
  const allTitleLines = wrap(fitTextToFont(event.name, titleFont), titleFont, 20, CONTENT_W);
  const titleLines = allTitleLines.slice(0, 3);
  if (allTitleLines.length > 3) {
    let last = titleLines[2].replace(/[\s,.;:]+$/, "");
    while (last.length > 1 && titleFont.widthOfTextAtSize(`${last}…`, 20) > CONTENT_W) last = last.slice(0, -1);
    titleLines[2] = `${last}…`;
  }
  const headerH = 14 + titleLines.length * 24 + 6;
  const printed = `Printed ${printedAt.toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" })}`;
  const firstTop = PAGE_H - MARGIN_TOP - headerH - 6;
  const nextTop = PAGE_H - MARGIN_TOP - 18;
  const pages = paginate(s.rows, firstTop, nextTop);
  const runningTail = " · Function sheet";
  const nameLines = wrap(fitTextToFont(event.name, fonts.bold), fonts.bold, 8, CONTENT_W - fonts.bold.widthOfTextAtSize(`…${runningTail}`, 8));
  const running = `${nameLines[0]}${nameLines.length > 1 ? "…" : ""}${runningTail}`;

  pages.forEach((placed, i) => {
    const page = pdf.addPage([PAGE_W, PAGE_H]);
    if (i === 0) {
      page.drawText("FUNCTION SHEET", { x: MARGIN_X, y: PAGE_H - MARGIN_TOP - 8, size: 8, font: fonts.bold, color: C.accent });
      titleLines.forEach((line, n) => page.drawText(line, { x: MARGIN_X, y: PAGE_H - MARGIN_TOP - 14 - 20 - n * 24, size: 20, font: titleFont, color: C.ink }));
      page.drawLine({ start: { x: MARGIN_X, y: firstTop + 8 }, end: { x: MARGIN_X + CONTENT_W, y: firstTop + 8 }, thickness: 1.2, color: C.ink });
    } else {
      page.drawText(running, { x: MARGIN_X, y: PAGE_H - MARGIN_TOP - 8, size: 8, font: fonts.bold, color: C.muted });
      page.drawLine({ start: { x: MARGIN_X, y: nextTop + 4 }, end: { x: MARGIN_X + CONTENT_W, y: nextTop + 4 }, thickness: 0.5, color: C.rule });
    }
    for (const { row, top } of placed) row.draw(page, top);
    const foot = `Page ${i + 1} of ${pages.length}`;
    page.drawText(printed, { x: MARGIN_X, y: FOOTER_H - 4, size: SMALL, font: fonts.regular, color: C.faint });
    page.drawText(foot, { x: PAGE_W - MARGIN_X - fonts.regular.widthOfTextAtSize(foot, SMALL), y: FOOTER_H - 4, size: SMALL, font: fonts.regular, color: C.faint });
  });

  // Each floorplan's own pages, as Floorplans prints them.
  for (const plan of data.floorplans) {
    const source = await PDFDocument.load(plan.pdf);
    const copied = await pdf.copyPages(source, source.getPageIndices());
    copied.forEach((p) => pdf.addPage(p));
  }
  return pdf.save();
}
