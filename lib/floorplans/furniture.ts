/**
 * The furniture library: the stages, bars, lecterns, poseurs and odd-sized tables the floorplan tools
 * offer in their Add menus. It lives in Settings so everyone draws with the same sizes; until someone
 * changes it, the defaults below are used.
 *
 * Standard rounds, cabarets, the rectangular and top tables, seating, rooms, text, keep-clear zones and
 * entrances aren't in here: they're built in.
 */
import { nextTableNumber } from "@/lib/floorplans/geometry";
import type { FloorplanCanvasObject } from "@/types";

/** A numbered table with chairs, or a plain piece of furniture (a shape with a name). */
export type FurnitureKind = "table" | "item";
export type FurnitureShape = "rect" | "round";

export type FurnitureItem = {
  /** Stable id; the defaults use readable ones ("stage"). */
  id: string;
  /** Shown in the Add menu, and printed on furniture when `showName` is on. */
  name: string;
  kind: FurnitureKind;
  shape: FurnitureShape;
  /** Metres. Round: the diameter. */
  widthM: number;
  /** Metres, rectangular only (front to back). */
  depthM: number;
  /** Tables only. */
  seats: number;
  /** Rectangular tables only: chairs along the front edge only. */
  seatsOneSide?: boolean;
  /** Furniture only: hex colour, or "none" for an outline. */
  fill?: string;
  /** Furniture only: lies on the floor (stage, dance floor), so it's drawn under tables and chairs. */
  floor?: boolean;
  /** Furniture only: print the name on it. */
  showName?: boolean;
};

export const MAX_FURNITURE_ITEMS = 100;
export const MAX_FURNITURE_SIZE_M = 50;
export const MAX_FURNITURE_SEATS = 60;

export const DEFAULT_FURNITURE: FurnitureItem[] = [
  { id: "stage", name: "Stage", kind: "item", shape: "rect", widthM: 6, depthM: 3, seats: 0, fill: "#8a96a3", floor: true, showName: true },
  { id: "dance-floor", name: "Dance floor", kind: "item", shape: "rect", widthM: 5, depthM: 5, seats: 0, fill: "#d6cbe8", floor: true, showName: true },
  { id: "bar", name: "Bar", kind: "item", shape: "rect", widthM: 4, depthM: 0.8, seats: 0, fill: "#ecdcb4", showName: true },
  { id: "buffet", name: "Buffet", kind: "item", shape: "rect", widthM: 4.8, depthM: 0.9, seats: 0, fill: "#c3dfc9", showName: true },
  { id: "av-desk", name: "AV desk", kind: "item", shape: "rect", widthM: 1.8, depthM: 0.8, seats: 0, fill: "#d9dde2", showName: true },
  { id: "lectern", name: "Lectern", kind: "item", shape: "rect", widthM: 0.6, depthM: 0.5, seats: 0, fill: "#c9b79c", showName: false },
  { id: "poseur", name: "Poseur table", kind: "item", shape: "round", widthM: 0.7, depthM: 0.7, seats: 0, fill: "#f3ede2", showName: false },
  { id: "pillar", name: "Pillar", kind: "item", shape: "round", widthM: 0.5, depthM: 0.5, seats: 0, fill: "#8a96a3", showName: false }
];

/** The library to offer: the saved one, or the defaults when it's never been changed. */
export function furnitureLibrary(saved: FurnitureItem[] | null | undefined): FurnitureItem[] {
  return saved ?? DEFAULT_FURNITURE;
}

/** "1.8 × 0.6 m", "Ø 0.7 m". */
export function furnitureSizeText(item: FurnitureItem): string {
  const m = (n: number) => `${Math.round(n * 100) / 100}`;
  return item.shape === "round" ? `Ø ${m(item.widthM)} m` : `${m(item.widthM)} × ${m(item.depthM)} m`;
}

/** A plan object for `item`, centred on `c`, at real-world size for a plan at `upm` units per metre. */
export function buildFurniture(
  item: FurnitureItem,
  c: { x: number; y: number },
  existing: FloorplanCanvasObject[],
  upm: number
): FloorplanCanvasObject {
  const id = crypto.randomUUID();
  const w = Math.max(2, item.widthM * upm);
  const d = Math.max(2, (item.shape === "round" ? item.widthM : item.depthM) * upm);
  if (item.kind === "table") {
    const seats = Math.max(0, Math.min(MAX_FURNITURE_SEATS, Math.round(item.seats)));
    const tableNumber = nextTableNumber(existing);
    if (item.shape === "round") return { id, type: "table", tableNumber, x: c.x, y: c.y, radius: w / 2, seats };
    return {
      id,
      type: "table",
      tableNumber,
      shape: "rect",
      x: c.x,
      y: c.y,
      width: w,
      height: d,
      radius: Math.min(w, d) / 2,
      seats,
      ...(item.seatsOneSide ? { seatsOneSide: true } : {})
    };
  }
  const label = item.showName ? item.name : undefined;
  if (item.shape === "round") return { id, type: "circle", x: c.x, y: c.y, radius: w / 2, label, fill: item.fill };
  // The library's stage stays the stage whatever it's called and whether or not its name is shown.
  const stage = item.id === "stage" || /stage/i.test(item.name);
  return { id, type: "rect", x: c.x - w / 2, y: c.y - d / 2, width: w, height: d, label, fill: item.fill, ...(stage ? { stage: true } : {}) };
}
