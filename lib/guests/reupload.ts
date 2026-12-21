import { normalizeDietary } from "@/lib/csv/validation";
import type { GuestRecord } from "@/types";

/**
 * Merging a revised guest list into one that has already been edited by hand.
 *
 * Three versions of each guest are compared, field by field:
 *   - `baseline`: the guest as last imported from a file,
 *   - `current`:  the guest now, including manual edits,
 *   - `next`:     the guest in the newly uploaded file.
 * A field the file didn't change keeps its current value (so manual edits survive); a field only the
 * file changed takes the file's value; a field both changed differently is a conflict to resolve.
 */

export const MERGE_FIELDS = ["name", "tableNumber", "starter", "main", "dessert", "dietaryOriginal"] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];

export const MERGE_FIELD_LABELS: Record<MergeField, string> = {
  name: "Name",
  tableNumber: "Table",
  starter: "Starter",
  main: "Main",
  dessert: "Dessert",
  dietaryOriginal: "Dietary"
};

export interface FieldChange {
  field: MergeField;
  from: string;
  to: string;
}

export interface FieldConflict {
  field: MergeField;
  /** Value in the last imported file. */
  original: string;
  mine: string;
  file: string;
}

export interface MatchedGuest {
  /** Id the guest keeps (their current id). */
  id: string;
  /** The guest as last imported. */
  base: GuestRecord;
  current: GuestRecord;
  next: GuestRecord;
  /** Fields the new file changed that will be applied. */
  changes: FieldChange[];
  /** Fields changed both by hand and in the new file, to different values. */
  conflicts: FieldConflict[];
  /** How many hand-edited fields are carried over untouched. */
  editsKept: number;
}

export interface ReuploadPlan {
  matched: MatchedGuest[];
  /** In the new file, not in the list before. */
  added: GuestRecord[];
  /** In the list now, missing from the new file. */
  removed: GuestRecord[];
  /** Added by hand (never in a file) and still not in the new file: always kept. */
  manualOnly: GuestRecord[];
  /** Guests deleted by hand that the new file still contains: they stay deleted. */
  stillDeleted: Array<{ /** Id they had when last imported. */ id: string; next: GuestRecord }>;
  /** Names shared by several guests that couldn't be told apart; those guests are left in removed and added. */
  ambiguousNames: string[];
  /** True when the new file changes nothing about the guest list. */
  unchanged: boolean;
  editsKept: number;
}

export type ConflictChoice = "mine" | "file";

export interface ReuploadChoices {
  /** Keyed `${guestId}:${field}`; conflicts default to keeping the hand-made edit. */
  conflicts: Record<string, ConflictChoice>;
  /** Ids of `removed` guests to keep even though the new file dropped them. */
  keepRemoved: string[];
}

const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
const value = (guest: GuestRecord, field: MergeField) => (guest[field] ?? "").trim();

/** Everything about a guest apart from who they are and where they sit. */
const details = (guest: GuestRecord) =>
  JSON.stringify([value(guest, "starter"), value(guest, "main"), value(guest, "dessert"), value(guest, "dietaryOriginal")]);

/**
 * Matches guests to rows of the new file that share a key, but only where it can't go wrong: one of
 * each, or several that are identical anyway. The rest wait for a looser key, or for the user.
 */
function matchUnambiguous(
  guests: GuestRecord[],
  freeNext: Set<GuestRecord>,
  incomingFor: Map<string, GuestRecord>,
  currentById: Map<string, GuestRecord>,
  keyOf: (guest: GuestRecord, isNext: boolean) => string[]
) {
  const groups = new Map<string, { left: GuestRecord[]; right: GuestRecord[] }>();
  const groupFor = (parts: string[]) => {
    const key = JSON.stringify(parts);
    const group = groups.get(key) ?? { left: [], right: [] };
    groups.set(key, group);
    return group;
  };
  guests.forEach((guest) => {
    if (!incomingFor.has(guest.id)) groupFor(keyOf(guest, false)).left.push(guest);
  });
  freeNext.forEach((guest) => groupFor(keyOf(guest, true)).right.push(guest));

  const same = (list: string[]) => new Set(list).size <= 1;
  const row = (guest: GuestRecord | undefined) => (guest ? `${guest.tableNumber.trim()}|${guest.lastName ?? ""}|${details(guest)}` : "deleted");
  groups.forEach(({ left, right }) => {
    if (!left.length || !right.length) return;
    // Alike means alike now as well as when imported: a hand-typed allergy tells two namesakes apart.
    const leftAlike = same(left.map((guest) => `${row(guest)}/${row(currentById.get(guest.id))}`));
    const rightAlike = same(right.map(row));
    const sure =
      (left.length === 1 && right.length === 1) ||
      (leftAlike && (rightAlike || left.length >= right.length)) ||
      (rightAlike && right.length >= left.length);
    if (!sure) return;
    left.slice(0, right.length).forEach((guest, index) => {
      incomingFor.set(guest.id, right[index]);
      freeNext.delete(right[index]);
    });
  });
}

/**
 * The surname to keep after a merge. One typed by hand stays; otherwise it follows the file. Either way
 * it has to belong to the name the guest ends up with, or a corrected name would print with both surnames.
 */
function mergedLastName(entry: MatchedGuest, name: string): string | undefined {
  const was = entry.base.lastName?.trim() ?? "";
  const mine = entry.current.lastName?.trim() ?? "";
  const file = entry.next.lastName?.trim() ?? "";
  const fits = (surname: string) => surname !== "" && name.toLowerCase().includes(surname.toLowerCase());
  const nameKept = nameKey(name) === nameKey(entry.current.name);
  if (mine && mine !== was && (nameKept || fits(mine))) return mine;
  if (fits(file)) return file;
  return mine && (nameKept || fits(mine)) ? mine : undefined;
}

/**
 * @param pairs Removed-guest id → added-guest id, for people the new file renamed ("these are the same person").
 */
export function planReupload(
  baseline: GuestRecord[],
  current: GuestRecord[],
  next: GuestRecord[],
  pairs: Record<string, string> = {}
): ReuploadPlan {
  const currentById = new Map(current.map((guest) => [guest.id, guest]));
  const baselineIds = new Set(baseline.map((guest) => guest.id));
  const nextById = new Map(next.map((guest) => [guest.id, guest]));
  // Guests the user has paired are held back from matching.
  const pairedNextIds = new Set(Object.values(pairs));

  const manual = current.filter((guest) => !baselineIds.has(guest.id));
  // Someone deleted and then typed back in is that person again, not a deletion to remember.
  const retyped = new Map<string, number>();
  manual.forEach((guest) => retyped.set(nameKey(guest.name), (retyped.get(nameKey(guest.name)) ?? 0) + 1));
  const known = baseline.filter((base) => {
    const left = retyped.get(nameKey(base.name)) ?? 0;
    if (currentById.has(base.id) || pairs[base.id] || !left) return true;
    retyped.set(nameKey(base.name), left - 1);
    return false;
  });

  const incomingFor = new Map<string, GuestRecord>();
  known.forEach((base) => {
    const paired = pairs[base.id] ? nextById.get(pairs[base.id]) : undefined;
    if (paired) incomingFor.set(base.id, paired);
  });
  const unmatchedKnown = known.filter((base) => !incomingFor.has(base.id));
  const freeNext = new Set(next.filter((guest) => !pairedNextIds.has(guest.id)));
  // Surest matches first, for everyone, so nobody takes a row that belongs to a namesake.
  const tableNow = (base: GuestRecord) => currentById.get(base.id)?.tableNumber ?? base.tableNumber;
  matchUnambiguous(unmatchedKnown, freeNext, incomingFor, currentById, (g) => [nameKey(g.name), g.tableNumber.trim(), details(g)]);
  matchUnambiguous(unmatchedKnown, freeNext, incomingFor, currentById, (g) => [nameKey(g.name), g.tableNumber.trim()]);
  matchUnambiguous(unmatchedKnown, freeNext, incomingFor, currentById, (g, isNext) => [
    nameKey(g.name),
    (isNext ? g.tableNumber : tableNow(g)).trim()
  ]);
  matchUnambiguous(unmatchedKnown, freeNext, incomingFor, currentById, (g) => [nameKey(g.name), details(g)]);
  matchUnambiguous(unmatchedKnown, freeNext, incomingFor, currentById, (g) => [nameKey(g.name)]);

  // Guests added by hand come after everyone from the last file.
  matchUnambiguous(manual, freeNext, incomingFor, currentById, (g) => [nameKey(g.name), g.tableNumber.trim()]);
  const unresolvedNames = new Set(
    known.filter((base) => currentById.has(base.id) && !incomingFor.has(base.id)).map((base) => nameKey(base.name))
  );
  matchUnambiguous(
    manual.filter((guest) => !unresolvedNames.has(nameKey(guest.name))),
    freeNext,
    incomingFor,
    currentById,
    (g) => [nameKey(g.name)]
  );

  const matched: MatchedGuest[] = [];
  const removed: GuestRecord[] = [];
  const stillDeleted: ReuploadPlan["stillDeleted"] = [];
  let editsKept = 0;

  const compare = (base: GuestRecord, now: GuestRecord, incoming: GuestRecord): MatchedGuest => {
    const changes: FieldChange[] = [];
    const conflicts: FieldConflict[] = [];
    let kept = 0;
    MERGE_FIELDS.forEach((field) => {
      const b = value(base, field);
      const c = value(now, field);
      const n = value(incoming, field);
      if (n === b) {
        if (c !== b) kept += 1;
        return;
      }
      if (c === n) return;
      if (c === b) changes.push({ field, from: c, to: n });
      else conflicts.push({ field, original: b, mine: c, file: n });
    });
    return { id: now.id, base, current: now, next: incoming, changes, conflicts, editsKept: kept };
  };

  known.forEach((base) => {
    const now = currentById.get(base.id);
    const incoming = incomingFor.get(base.id);
    if (now && incoming) {
      const entry = compare(base, now, incoming);
      editsKept += entry.editsKept;
      matched.push(entry);
    } else if (now && !incoming) {
      removed.push(now);
    } else if (!now && incoming) {
      stillDeleted.push({ id: base.id, next: incoming });
    }
  });

  // Guests added by hand that the new file now has: the file fills in what was left blank, and
  // anything typed that disagrees with it is a conflict to resolve (a new allergy must never be missed).
  const manualOnly: GuestRecord[] = [];
  manual.forEach((guest) => {
    const incoming = incomingFor.get(guest.id);
    if (!incoming) {
      manualOnly.push(guest);
      return;
    }
    const blank = { ...incoming, tableNumber: "", starter: "", main: "", dessert: "", dietaryOriginal: "", lastName: undefined };
    const entry = compare(blank, guest, incoming);
    editsKept += entry.editsKept;
    matched.push(entry);
  });

  const added = next.filter((guest) => freeNext.has(guest));
  // Same name on both sides but no way to tell who is who: the user links them in the review.
  const addedNames = new Set(added.map((guest) => nameKey(guest.name)));
  const ambiguousNames = [
    ...new Map(
      [...removed, ...manualOnly].filter((guest) => addedNames.has(nameKey(guest.name))).map((guest) => [nameKey(guest.name), guest.name.trim()])
    ).values()
  ];

  const unchanged =
    added.length === 0 &&
    removed.length === 0 &&
    matched.every((entry) => entry.changes.length === 0 && entry.conflicts.length === 0);

  return { matched, added, removed, manualOnly, stillDeleted, ambiguousNames, unchanged, editsKept };
}

function withField(guest: GuestRecord, field: MergeField, next: string): GuestRecord {
  if (field === "dietaryOriginal") {
    return { ...guest, dietaryOriginal: next, dietaryNormalized: normalizeDietary(next) };
  }
  return { ...guest, [field]: next };
}

/**
 * Applies a reviewed plan. Returns the merged guest list and the new baseline (the uploaded file's
 * rows, re-keyed to the ids the merged guests carry) for the next re-upload to compare against.
 */
export function applyReupload(
  plan: ReuploadPlan,
  next: GuestRecord[],
  choices: ReuploadChoices
): { guests: GuestRecord[]; baseline: GuestRecord[] } {
  const stamp = Date.now().toString(36);
  const mergedByNextId = new Map<string, GuestRecord>();
  const baselineByNextId = new Map<string, GuestRecord>();

  plan.matched.forEach((entry) => {
    let guest = entry.current;
    entry.changes.forEach((change) => {
      guest = withField(guest, change.field, change.to);
    });
    entry.conflicts.forEach((conflict) => {
      if (choices.conflicts[`${entry.id}:${conflict.field}`] === "file") {
        guest = withField(guest, conflict.field, conflict.file);
      }
    });
    guest = { ...guest, lastName: mergedLastName(entry, guest.name) };
    mergedByNextId.set(entry.next.id, guest);
    baselineByNextId.set(entry.next.id, { ...entry.next, id: entry.id });
  });

  // Deleted guests stay in the baseline while the file still lists them, so they aren't offered as new next time.
  plan.stillDeleted.forEach((entry) => {
    baselineByNextId.set(entry.next.id, { ...entry.next, id: entry.id });
  });

  plan.added.forEach((guest, index) => {
    const id = `guest-${stamp}-${index + 1}`;
    mergedByNextId.set(guest.id, { ...guest, id });
    baselineByNextId.set(guest.id, { ...guest, id });
  });

  // New-file order first, then anyone kept who isn't in the new file.
  const guests: GuestRecord[] = [];
  const baseline: GuestRecord[] = [];
  next.forEach((row) => {
    const merged = mergedByNextId.get(row.id);
    const base = baselineByNextId.get(row.id);
    if (merged) guests.push(merged);
    if (base) baseline.push(base);
  });
  const keep = new Set(choices.keepRemoved);
  plan.removed.filter((guest) => keep.has(guest.id)).forEach((guest) => guests.push(guest));
  plan.manualOnly.forEach((guest) => guests.push(guest));

  return { guests, baseline };
}
