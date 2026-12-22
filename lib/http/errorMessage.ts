import { ZodError } from "zod";

/** Plain-English names for settings people can actually change on screen. */
const FIELD_LABELS: Record<string, string> = {
  "tablePlan.tablesPerSheet": "Tables per sheet (table plan by table)",
  "tablePlanByPerson.tablesPerSheet": "Rows per page (table plan by person)",
  "placeCard.cardWidthMm": "Place card width",
  "placeCard.cardHeightMm": "Place card height",
  "theme.eventName": "Event name",
  "theme.primaryColor": "Primary colour",
  "theme.accentColor": "Accent colour",
  "theme.textColor": "Text colour"
};

type Issue = ZodError["issues"][number];

/**
 * Zod's own wording ("Too small: expected number to be >=20") in plain English. Messages written in
 * our schemas are kept as they are.
 */
function plainIssueMessage(issue: Issue): string {
  const m = issue.message;
  if (issue.code === "too_small" && m.startsWith("Too small")) {
    const min = Number(issue.minimum);
    if (issue.origin === "string") return min <= 1 ? "is required" : `must be at least ${min} characters`;
    if (issue.origin === "array" || issue.origin === "set") return `needs at least ${min}`;
    return `must be ${issue.inclusive ? "at least" : "more than"} ${min}`;
  }
  if (issue.code === "too_big" && m.startsWith("Too big")) {
    const max = Number(issue.maximum);
    if (issue.origin === "string") return `must be at most ${max} characters`;
    if (issue.origin === "array" || issue.origin === "set") return `can have at most ${max}`;
    return `must be ${issue.inclusive ? "at most" : "less than"} ${max}`;
  }
  if (issue.code === "invalid_type" && m.startsWith("Invalid input")) {
    if (issue.expected === "int") return "must be a whole number";
    return m.endsWith("received undefined") ? "is required" : `must be a ${issue.expected}`;
  }
  if (issue.code === "invalid_value" && m.startsWith("Invalid option")) return "isn't one of the allowed choices";
  if (issue.code === "invalid_format" && m.startsWith("Invalid")) return `isn't a valid ${issue.format}`;
  return m;
}

/** Turns a thrown value into a short, user-readable message (Zod errors become "field: problem"). */
export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    if (!issue) return fallback;
    const key = issue.path.join(".");
    const message = plainIssueMessage(issue);
    const friendly = FIELD_LABELS[key.replace(/^request\./, "")];
    if (friendly) return `${friendly}: ${message}`;
    const where = issue.path.length ? `${key}: ` : "";
    return `${where}${message}`;
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
