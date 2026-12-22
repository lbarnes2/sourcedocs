import type { FloorplanCanvasObject, FloorplanTableObject } from "@/types";
import { DEFAULT_UNITS_PER_METRE, objectBox, tableSeatCount } from "@/lib/floorplans/geometry";
import { furnishingAcrossLines, isFloorAreaFor, isFurnishing, isObstacle, objectOnOutline, prepare, preparedCollide } from "@/lib/floorplans/collision";
import { pointInPolygon } from "@/lib/floorplans/room";
import { wallRuns } from "@/lib/floorplans/openings";
import { borrowedOpenings, doorLinks, linkKey, openPartitions, withBorrowedOpenings } from "@/lib/floorplans/spaces";
import { seatingSeatCount, seatingWheelchairCount } from "@/lib/floorplans/seating";
import { guestCountFor, naturalTableCompare, tableKey, type TableGuestMap } from "@/lib/floorplans/guests";

export interface PlanIssue {
  id: string;
  severity: "error" | "warning" | "info";
  message: string;
  /** Objects to select when the issue is clicked. */
  objectIds: string[];
}

export interface PlanTotals {
  tables: number;
  seats: number;
  /** Guests seated at tables that are on the plan; null without a guest list. */
  guests: number | null;
  /** Theatre-style seating blocks and the chairs in them. */
  blocks: number;
  theatreSeats: number;
  wheelchairSpaces: number;
}

export function planTotals(objects: FloorplanCanvasObject[], guests: TableGuestMap | null): PlanTotals {
  let tables = 0;
  let seats = 0;
  let seated = 0;
  let blocks = 0;
  let theatreSeats = 0;
  let wheelchairSpaces = 0;
  const seen = new Set<string>();
  for (const obj of objects) {
    if (obj.type === "seating") {
      blocks += 1;
      theatreSeats += seatingSeatCount(obj);
      wheelchairSpaces += seatingWheelchairCount(obj);
      continue;
    }
    if (obj.type !== "table") continue;
    tables += 1;
    seats += tableSeatCount(obj);
    const key = tableKey(obj.tableNumber);
    if (guests && !seen.has(key)) {
      seen.add(key);
      seated += guests[key]?.count ?? 0;
    }
  }
  return { tables, seats, guests: guests ? seated : null, blocks, theatreSeats, wheelchairSpaces };
}

const OVERLAP_CHECK_LIMIT = 400;

/** "tables", "seating blocks", or "tables and seating blocks" for the objects in `ids`. */
function furnishingNoun(objects: FloorplanCanvasObject[], ids: Set<string>): string {
  const picked = objects.filter((o) => ids.has(o.id));
  const tables = picked.filter((o) => o.type === "table").length;
  const blocks = picked.length - tables;
  const one = picked.length === 1;
  if (!blocks) return one ? "table" : "tables";
  if (!tables) return one ? "seating block" : "seating blocks";
  return "tables and seating blocks";
}

export function buildPlanIssues(
  objects: FloorplanCanvasObject[],
  guests: TableGuestMap | null,
  unitsPerMetre?: number | null
): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const tables = objects.filter((o): o is FloorplanTableObject => o.type === "table");

  const byNumber = new Map<string, FloorplanTableObject[]>();
  for (const t of tables) {
    const key = tableKey(t.tableNumber);
    const list = byNumber.get(key);
    if (list) list.push(t);
    else byNumber.set(key, [t]);
  }
  Array.from(byNumber.entries())
    .filter(([, list]) => list.length > 1)
    .sort(([a], [b]) => naturalTableCompare(a, b))
    .forEach(([key, list]) => {
      issues.push({
        id: `dup-${key}`,
        severity: "error",
        message: `Table number ${key} is used ${list.length} times.`,
        objectIds: list.map((t) => t.id)
      });
    });

  if (guests) {
    const planned = new Set(byNumber.keys());
    Array.from(byNumber.entries())
      .sort(([a], [b]) => naturalTableCompare(a, b))
      .forEach(([key, list]) => {
        const count = guestCountFor(key, guests);
        if (count == null) return;
        const seats = tableSeatCount(list[0]);
        if (count > seats) {
          issues.push({
            id: `over-${key}`,
            severity: "error",
            message: `Table ${key} has ${count} guest${count === 1 ? "" : "s"} for ${seats} seat${seats === 1 ? "" : "s"}.`,
            objectIds: [list[0].id]
          });
        } else if (count === 0) {
          issues.push({
            id: `empty-${key}`,
            severity: "info",
            message: `Table ${key} has no guests assigned.`,
            objectIds: [list[0].id]
          });
        }
      });

    const missing = Object.keys(guests)
      .filter((key) => !planned.has(key))
      .sort(naturalTableCompare);
    if (missing.length) {
      const guestTotal = missing.reduce((sum, key) => sum + guests[key].count, 0);
      issues.push({
        id: "missing-tables",
        severity: "warning",
        message: `${guestTotal} guest${guestTotal === 1 ? "" : "s"} sit${guestTotal === 1 ? "s" : ""} at ${
          missing.length === 1 ? "table" : "tables"
        } not on the plan: ${missing.join(", ")}.`,
        objectIds: []
      });
    }
  }

  const furnishings = objects.filter(isFurnishing);
  if (furnishings.length <= OVERLAP_CHECK_LIMIT) {
    // Shape-accurate: round tables and chairs are circles, so diagonal neighbours and rotated tables
    // aren't flagged just because their bounding boxes meet.
    const prepped = furnishings.map(prepare);
    const overlapping = new Set<string>();
    for (let i = 0; i < prepped.length; i += 1) {
      for (let j = i + 1; j < prepped.length; j += 1) {
        if (preparedCollide(prepped[i], prepped[j])) {
          overlapping.add(furnishings[i].id);
          overlapping.add(furnishings[j].id);
        }
      }
    }
    if (overlapping.size) {
      issues.push({
        id: "overlap",
        severity: "warning",
        message: `${overlapping.size} ${furnishingNoun(furnishings, overlapping)} overlap or have chairs touching.`,
        objectIds: Array.from(overlapping)
      });
    }

    const obstacles = objects.filter(isObstacle).map(prepare);
    const blockedTables = new Set<string>();
    const blockingObjects = new Set<string>();
    for (const t of prepped) {
      for (const o of obstacles) {
        if (!preparedCollide(t, o) || isFloorAreaFor(o.obj, t.obj)) continue;
        blockedTables.add(t.obj.id);
        blockingObjects.add(o.obj.id);
      }
    }
    if (blockedTables.size) {
      const n = blockedTables.size;
      issues.push({
        id: "obstacle",
        severity: "warning",
        message: `${n} ${furnishingNoun(furnishings, blockedTables)} run${n === 1 ? "s" : ""} into a pillar, stage, bar, door swing or other object.`,
        objectIds: [...Array.from(blockedTables), ...Array.from(blockingObjects)]
      });
    }

    // A closed partition is a wall on the day: seats standing across one would be split by it.
    const links = doorLinks(objects, unitsPerMetre);
    const closed = links.filter((l) => l.partition && !l.open);
    const across = new Set<string>();
    for (const l of closed) {
      // The wall gap between the two rooms' walls along the partition (a line where the walls meet).
      const strip = [l.ends[0], l.ends[1], l.across[1], l.across[0]];
      for (const f of furnishings) {
        if (across.has(f.id)) continue;
        const b = objectBox(f);
        if (objectOnOutline(f, strip, 0) || pointInPolygon({ x: b.cx, y: b.cy }, strip)) {
          across.add(f.id);
        }
      }
    }
    if (across.size) {
      const n = across.size;
      issues.push({
        id: "closed-partition",
        severity: "warning",
        message: `${n} ${furnishingNoun(furnishings, across)} stand${n === 1 ? "s" : ""} across a closed partition. Open it, or move ${n === 1 ? "it" : "them"} into one room.`,
        objectIds: Array.from(across)
      });
    }

    // Walls, less the doorways, openings and open partitions furniture can stand in.
    const open = openPartitions(links);
    const borrowed = borrowedOpenings(links);
    const wallLines = objects.flatMap((o) => {
      if (o.type !== "room") return [];
      const openings = (o.openings ?? []).filter((w) => w.kind !== "window" && (w.kind !== "partition" || open.has(linkKey(o.id, w.id))));
      const { closed: whole, runs } = wallRuns(withBorrowedOpenings({ ...o, openings }, borrowed, open));
      return whole ? runs.map((run) => [...run, run[0]]) : runs;
    });
    // Chairs pushed right up to a wall are fine.
    const slack = 0.05 * (unitsPerMetre ?? DEFAULT_UNITS_PER_METRE);
    const onWall = new Set(
      wallLines.length ? furnishings.filter((f) => !across.has(f.id) && furnishingAcrossLines(f, wallLines, slack)).map((f) => f.id) : []
    );
    if (onWall.size) {
      const n = onWall.size;
      issues.push({
        id: "across-wall",
        severity: "warning",
        message: `${n} ${furnishingNoun(furnishings, onWall)} stand${n === 1 ? "s" : ""} across a wall.`,
        objectIds: Array.from(onWall)
      });
    }
  }

  return issues;
}
