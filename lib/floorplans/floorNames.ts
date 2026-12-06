/**
 * Floor names on a venue map: which storey a name means, so floors named differently for the same storey
 * ("Floor 1", "1st floor", "First floor") are treated as one when rooms come in from MazeMap or another
 * venue, and new floors go in their place, lowest first.
 */
import type { VenueFloor } from "@/types";

/** Floors by number, named as the venue map's Add floor names them. */
export const ORDINALS = ["Ground", "First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth", "Ninth", "Tenth"];

const norm = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

/** Storeys between whole floors, by their usual names: matched by name, not by level. */
const IN_BETWEEN: Record<string, { name: string; level: number }> = {
  lg: { name: "lower ground floor", level: -0.5 },
  "lower ground": { name: "lower ground floor", level: -0.5 },
  "lower ground floor": { name: "lower ground floor", level: -0.5 },
  ug: { name: "upper ground floor", level: 0.5 },
  "upper ground": { name: "upper ground floor", level: 0.5 },
  "upper ground floor": { name: "upper ground floor", level: 0.5 },
  m: { name: "mezzanine", level: 0.5 },
  mezzanine: { name: "mezzanine", level: 0.5 }
};

/** Which storey a floor name means (0 ground, 1 first, -1 basement, 0.5 a mezzanine…), or null when it doesn't say. */
export function floorLevel(name: string): number | null {
  const n = norm(name);
  const number = /^(?:floor |level )?(-?\d+)$/.exec(n) ?? /^(\d+)(?:st|nd|rd|th) floor$/.exec(n);
  if (number) return Number(number[1]);
  const ordinal = /^(\w+) floor$/.exec(n);
  const at = ordinal ? ORDINALS.findIndex((o) => o.toLowerCase() === ordinal[1]) : -1;
  if (at >= 0) return at;
  if (n === "g" || n === "gf" || n === "ground") return 0;
  if (n === "basement" || n === "b") return -1;
  return IN_BETWEEN[n]?.level ?? null;
}

/**
 * Names that mean the same floor share a key: whole storeys by number ("Floor 1" is "First floor"), floors
 * in between by name (a mezzanine and an upper ground floor are both half way up, but aren't the same floor).
 */
export function floorKey(name: string): string {
  const level = floorLevel(name);
  if (level != null && Number.isInteger(level)) return `#${level}`;
  const n = norm(name);
  return IN_BETWEEN[n]?.name ?? n;
}

/** `floors` with `floor` added in its place (lowest first), or on top when its name doesn't say which storey. */
export function withFloorInOrder(floors: VenueFloor[], floor: VenueFloor): VenueFloor[] {
  const level = floorLevel(floor.name);
  const above = level == null ? -1 : floors.findIndex((f) => (floorLevel(f.name) ?? -Infinity) > level);
  return above < 0 ? [...floors, floor] : [...floors.slice(0, above), floor, ...floors.slice(above)];
}
