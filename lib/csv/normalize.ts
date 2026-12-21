import Papa from "papaparse";
import type { ColumnMapping, GuestRecord, RawCsvRow, ValidationIssue } from "@/types";
import { normalizeDietary, validateGuests } from "@/lib/csv/validation";
import { formatTableLabel, looksLikeTableHeading, normalizeTableValue } from "@/lib/event/tableLabel";

function safeValue(row: RawCsvRow, columnName?: string): string {
  if (!columnName) return "";
  return (row[columnName] ?? "").trim();
}

function composeName(row: RawCsvRow, mapping: ColumnMapping): string {
  if (mapping.name) return safeValue(row, mapping.name);
  const first = safeValue(row, mapping.firstName);
  const last = safeValue(row, mapping.lastName);
  return `${first} ${last}`.trim();
}

/** Papa puts cells beyond the header row under `__parsed_extra`; they are not guest data. */
function dropExtraCells(rows: RawCsvRow[]): RawCsvRow[] {
  rows.forEach((row) => {
    delete (row as Record<string, unknown>).__parsed_extra;
  });
  return rows;
}

export interface ParsedCsv {
  headers: string[];
  rows: RawCsvRow[];
  /** Spreadsheet row number of each entry in `rows`, counting the blank rows that were left out. */
  rowNumbers: number[];
  /** Spreadsheet rows with more or fewer cells than the header row. */
  raggedRows: number[];
}

export function parseCsv(csvText: string): ParsedCsv {
  if (!csvText.trim()) throw new Error("That file is empty.");
  const parsed = Papa.parse<RawCsvRow>(csvText, {
    header: true,
    skipEmptyLines: true,
    transformHeader: (header) => header.trim()
  });

  // Papa numbers rows after dropping blank lines, so count them again with the blank ones left in.
  const numbers: number[] = [];
  Papa.parse<string[]>(csvText, { delimiter: parsed.meta.delimiter, skipEmptyLines: false }).data.forEach((cells, index) => {
    if (cells.length > 1 || cells[0] !== "") numbers.push(index + 1);
  });
  const rowNumbers = parsed.data.map((_, index) => numbers[index + 1] ?? index + 2);

  // Rows with too many or too few cells are common in hand-edited sheets and still parse usefully, and
  // a list with only a name column has no delimiter to find.
  const fatal = parsed.errors.filter((error) => error.type !== "FieldMismatch" && error.code !== "UndetectableDelimiter");
  if (fatal.length) {
    const details = fatal
      .slice(0, 3)
      .map((error) => (typeof error.row === "number" ? `row ${rowNumbers[error.row] ?? error.row + 2}: ${error.message}` : error.message));
    const more = fatal.length > 3 ? ` (and ${fatal.length - 3} more)` : "";
    throw new Error(`Couldn't read that file — ${details.join("; ")}${more}.`);
  }

  const headers = (parsed.meta.fields ?? []).filter((field) => field !== "__parsed_extra");
  const raggedRows = Array.from(
    new Set(
      parsed.errors
        .filter((error) => error.type === "FieldMismatch" && typeof error.row === "number")
        .map((error) => rowNumbers[error.row as number])
    )
  );
  return { headers, rows: dropExtraCells(parsed.data), rowNumbers, raggedRows };
}

function nonEmptyCells(row: RawCsvRow): string[] {
  return Object.values(row)
    .map((value) => (value ?? "").trim())
    .filter(Boolean);
}

/**
 * A row that only names a table, e.g. "Table 4" on its own line above that table's guests,
 * or a table-column value with nothing else filled in.
 */
function tableHeadingFor(
  row: RawCsvRow,
  mapping: ColumnMapping,
  /** No guest has a table of their own, so tables can only come from rows like this. */
  tablesFromHeadings: boolean
): { table: string; bareTableCell: boolean } | null {
  const cells = nonEmptyCells(row);
  if (cells.length === 0) return null;
  const distinct = Array.from(new Set(cells));
  if (distinct.length === 1 && looksLikeTableHeading(distinct[0])) {
    return { table: distinct[0], bareTableCell: false };
  }

  // "Table 4" typed into the name column, perhaps with a note beside it ("10 guests").
  const nameCell = safeValue(row, mapping.name ?? mapping.firstName);
  if (looksLikeTableHeading(nameCell)) return { table: nameCell, bareTableCell: false };
  const name = composeName(row, mapping);
  if (/^table\s*\d+[a-z]?$/i.test(name)) return { table: name, bareTableCell: false };

  if (!name) {
    // e.g. "Table 4" | "10 guests" in other columns.
    const headingCell = cells.find(looksLikeTableHeading);
    // Where guests have their own table, a table with other details beside it is a guest missing their name.
    if (headingCell && (tablesFromHeadings || !guestDetails(row, mapping, headingCell).length)) {
      return { table: headingCell, bareTableCell: false };
    }
    const tableValue = safeValue(row, mapping.table);
    if (tablesFromHeadings && tableValue && distinct.length === 1 && distinct[0] === tableValue) {
      return { table: tableValue, bareTableCell: true };
    }
  }
  return null;
}

/** Meal choices and dietary requirements on a row, leaving out the cell that names the table. */
function guestDetails(row: RawCsvRow, mapping: ColumnMapping, headingCell: string): string[] {
  return [mapping.starter, mapping.main, mapping.dessert, mapping.dietary]
    .map((column) => safeValue(row, column))
    .filter((cell) => cell && cell !== headingCell);
}

function shorten(text: string): string {
  return text.length > 80 ? `${text.slice(0, 77)}…` : text;
}

export interface NormalizeResult {
  guests: GuestRecord[];
  /** Rows left out of the guest list (no name) and headings worth checking, reported as warnings. */
  skipped: ValidationIssue[];
}

/**
 * Builds guests from spreadsheet rows. Handles two layouts:
 * - a table column on every guest row, and
 * - "Table x" heading rows, where following guests inherit the table until the next heading.
 * Rows with no name are dropped with a warning rather than blocking export.
 */
export function normalizeRowsWithNotices(rows: RawCsvRow[], mapping: ColumnMapping, rowNumbers?: number[]): NormalizeResult {
  const rowNumber = (index: number) => rowNumbers?.[index] ?? index + 2;
  const tablesFromHeadings = !rows.some((row) => {
    const name = composeName(row, mapping);
    return name && !looksLikeTableHeading(name) && safeValue(row, mapping.table);
  });
  const guests: GuestRecord[] = [];
  const skipped: ValidationIssue[] = [];
  let currentTable = "";

  rows.forEach((row, index) => {
    const heading = tableHeadingFor(row, mapping, tablesFromHeadings);
    if (heading !== null) {
      currentTable = normalizeTableValue(heading.table);
      const left = guestDetails(row, mapping, heading.table);
      const label = formatTableLabel(currentTable);
      if (left.length) {
        skipped.push({
          code: "skipped_row",
          severity: "warning",
          message: `Row ${rowNumber(index)} was read as the heading for ${label}, so “${shorten(left.join(", "))}” on it was left out. If it's a guest, add their name.`,
          rowIndex: index
        });
      } else if (heading.bareTableCell) {
        // Could be a heading or a guest whose name is missing, so say how it was read.
        skipped.push({
          code: "skipped_row",
          severity: "warning",
          message: `Row ${rowNumber(index)} has no guest name, so it was read as a heading: guests below it are on ${label}. If it's a guest, add their name.`,
          rowIndex: index
        });
      }
      return;
    }

    const name = composeName(row, mapping);
    if (!name) {
      const cells = nonEmptyCells(row);
      if (cells.length === 0) return;
      // Meals and dietary first: they're what mustn't be lost.
      const details = guestDetails(row, mapping, "");
      const preview = [...new Set([safeValue(row, mapping.table), ...details, ...cells])].filter(Boolean).slice(0, 6).join(", ");
      skipped.push({
        code: "skipped_row",
        severity: "warning",
        message: `Skipped row ${rowNumber(index)}: no guest name (${shorten(preview)}).`,
        rowIndex: index
      });
      return;
    }

    const ownTable = normalizeTableValue(safeValue(row, mapping.table));
    const dietaryOriginal = safeValue(row, mapping.dietary);
    guests.push({
      id: `guest-${index + 1}`,
      tableNumber: ownTable || currentTable,
      name,
      // With separate first / last name columns the surname is known, not guessed.
      ...(!mapping.name && safeValue(row, mapping.lastName) ? { lastName: safeValue(row, mapping.lastName) } : {}),
      starter: safeValue(row, mapping.starter),
      main: safeValue(row, mapping.main),
      dessert: safeValue(row, mapping.dessert),
      dietaryOriginal,
      dietaryNormalized: normalizeDietary(dietaryOriginal)
    });
  });

  return { guests, skipped };
}

export function normalizeRows(rows: RawCsvRow[], mapping: ColumnMapping): GuestRecord[] {
  return normalizeRowsWithNotices(rows, mapping).guests;
}

export function normalizeAndValidate(rows: RawCsvRow[], mapping: ColumnMapping, raggedRows: number[] = [], rowNumbers?: number[]) {
  const { guests, skipped } = normalizeRowsWithNotices(rows, mapping, rowNumbers);
  if (raggedRows.length) {
    const shown = raggedRows.slice(0, 10).join(", ");
    skipped.unshift({
      code: "ragged_row",
      severity: "warning",
      message: `${raggedRows.length === 1 ? "Row" : "Rows"} ${shown}${raggedRows.length > 10 ? "…" : ""} ${
        raggedRows.length === 1 ? "has" : "have"
      } more or fewer cells than the header row — check the columns line up for ${raggedRows.length === 1 ? "that guest" : "those guests"}.`
    });
  }
  const requiredCourses = (["starter", "main", "dessert"] as const).filter(
    (course) => Boolean(mapping[course])
  );
  const validation = validateGuests(guests, { requiredCourses });
  return { guests, validation: { issues: [...skipped, ...validation.issues] } };
}
