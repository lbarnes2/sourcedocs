import {
  DEFAULT_UNITS_PER_METRE,
  ROUND_TABLE_SIZES,
  nextTableNumber,
  recommendedRectSize,
  roundTableRadius,
  type RoundTableSize
} from "@/lib/floorplans/geometry";
import { buildFurniture, type FurnitureItem } from "@/lib/floorplans/furniture";
import { tableTemplate } from "@/lib/floorplans/model";
import { rectangularRoom } from "@/lib/floorplans/room";
import { DEFAULT_CHAIRS, seatingDimensions, type ChairType } from "@/lib/floorplans/seating";
import type { FloorplanCanvasObject, FloorplanRectObject } from "@/types";

export interface ObjectPreset {
  id: string;
  label: string;
  /** Floor furniture is inserted underneath existing objects so tables stay clickable on top. */
  behind: boolean;
  /** `upm` is canvas units per metre, so furniture is created at its real-world size. */
  build: (centre: { x: number; y: number }, existing: FloorplanCanvasObject[], upm: number) => FloorplanCanvasObject;
}

/** Real-world size in metres. */
/** `recommendedRectSize` is expressed at the default 24 units/m; rescale for the plan's scale. */
function scaledRect(size: { width: number; height: number }, upm: number) {
  const k = upm / DEFAULT_UNITS_PER_METRE;
  return { width: Math.max(6, Math.round(size.width * k)), height: Math.max(6, Math.round(size.height * k)) };
}

function rectPreset(
  id: string,
  label: string,
  widthM: number,
  heightM: number,
  fill: string,
  behind = false
): ObjectPreset {
  return {
    id,
    label,
    behind,
    build: (c, _existing, upm) => {
      const width = Math.max(6, Math.round(widthM * upm));
      const height = Math.max(6, Math.round(heightM * upm));
      return {
        id: crypto.randomUUID(),
        type: "rect",
        x: c.x - width / 2,
        y: c.y - height / 2,
        width,
        height,
        label,
        fill
      };
    }
  };
}

/** Marks the shape as an exit, so it counts towards the plan's exit width. */
function exitPreset(preset: ObjectPreset): ObjectPreset {
  return { ...preset, build: (c, existing, upm) => ({ ...(preset.build(c, existing, upm) as FloorplanRectObject), exit: true }) };
}

function roundTablePreset(id: string, label: string, size: RoundTableSize): ObjectPreset {
  return {
    id,
    label,
    behind: false,
    build: (c, existing, upm) => ({
      id: crypto.randomUUID(),
      type: "table",
      tableNumber: nextTableNumber(existing),
      x: c.x,
      y: c.y,
      radius: roundTableRadius(size, upm),
      seats: ROUND_TABLE_SIZES[size].seats
    })
  };
}

/**
 * One cabaret table: the same table "Fill an area" makes with the Cabaret type and this round size,
 * open side facing up the page (towards a stage at the top). Turn it with the rotate handle.
 */
function cabaretTablePreset(id: string, label: string, size: RoundTableSize): ObjectPreset {
  return {
    id,
    label,
    behind: false,
    build: (c, existing, upm) => ({
      id: crypto.randomUUID(),
      type: "table",
      tableNumber: nextTableNumber(existing),
      x: c.x,
      y: c.y,
      ...tableTemplate(ROUND_TABLE_SIZES[size].seats, "cabaret", upm / DEFAULT_UNITS_PER_METRE, size)
    })
  };
}

/** A block of theatre seating, in the default chair (the first chair type). */
function seatingPreset(chairs: ChairType[]): ObjectPreset {
  return {
    id: "seating",
    label: "Seating block",
    behind: false,
    build: (c, _existing, upm) => ({
      id: crypto.randomUUID(),
      type: "seating",
      x: c.x,
      y: c.y,
      rows: 6,
      seatsPerRow: 10,
      ...seatingDimensions(undefined, upm, {}, chairs)
    })
  };
}

/** A one-chair seating block: it rotates, counts in the seat totals and prints like any other chair. */
function singleChairPreset(chairs: ChairType[]): ObjectPreset {
  return {
    id: "chair",
    label: "Single chair",
    behind: false,
    build: (c, _existing, upm) => ({
      id: crypto.randomUUID(),
      type: "seating",
      x: c.x,
      y: c.y,
      rows: 1,
      seatsPerRow: 1,
      ...seatingDimensions(undefined, upm, {}, chairs)
    })
  };
}

export const OBJECT_PRESETS: ObjectPreset[] = [
  roundTablePreset("round-6ft", "6 ft round", "6ft"),
  roundTablePreset("round-5ft", "5 ft round", "5ft"),
  cabaretTablePreset("cabaret-6ft", "6 ft cabaret", "6ft"),
  cabaretTablePreset("cabaret-5ft", "5 ft cabaret", "5ft"),
  {
    id: "rect-table",
    label: "Rectangular table",
    behind: false,
    build: (c, existing, upm) => {
      const size = scaledRect(recommendedRectSize(6, false), upm);
      return {
        id: crypto.randomUUID(),
        type: "table",
        tableNumber: nextTableNumber(existing),
        shape: "rect",
        x: c.x,
        y: c.y,
        radius: size.height / 2,
        width: size.width,
        height: size.height,
        seats: 6
      };
    }
  },
  {
    id: "top-table",
    label: "Top table",
    behind: false,
    build: (c, _existing, upm) => {
      const size = scaledRect(recommendedRectSize(10, true), upm);
      return {
        id: crypto.randomUUID(),
        type: "table",
        tableNumber: "Top",
        label: "Top table",
        shape: "rect",
        x: c.x,
        y: c.y,
        radius: size.height / 2,
        width: size.width,
        height: size.height,
        seats: 10,
        seatsOneSide: true
      };
    }
  },
  seatingPreset(DEFAULT_CHAIRS),
  singleChairPreset(DEFAULT_CHAIRS),
  exitPreset(rectPreset("entrance", "Entrance", 2, 0.5, "#efc4c4")),
  {
    id: "keep-clear",
    label: "Keep-clear zone",
    behind: true,
    build: (c, _existing, upm) => {
      const size = Math.round(2 * upm);
      return { id: crypto.randomUUID(), type: "rect", x: c.x - size / 2, y: c.y - size / 2, width: size, height: size, label: "Keep clear", fill: "none", keepClear: true };
    }
  },
  {
    id: "room",
    label: "Rectangular room",
    behind: true,
    build: (c, _existing, upm) => rectangularRoom(c, Math.round(18 * upm), Math.round(12 * upm))
  },
  {
    id: "text",
    label: "Text label",
    behind: false,
    build: (c) => ({ id: crypto.randomUUID(), type: "text", x: c.x - 24, y: c.y - 10, text: "Label", fontSize: 16 })
  }
];

/** A furniture-library entry (Settings › Floorplan furniture) as an Add-menu preset. */
export function furniturePreset(item: FurnitureItem): ObjectPreset {
  return {
    id: `furniture:${item.id}`,
    label: item.name,
    behind: item.kind === "item" && Boolean(item.floor),
    build: (c, existing, upm) => buildFurniture(item, c, existing, upm)
  };
}

/**
 * The built-in presets plus the furniture library's, for looking one up by id. Seating starts in the
 * default chair type from Settings.
 */
export function allPresets(library: { furniture: FurnitureItem[]; chairs: ChairType[] }): ObjectPreset[] {
  const seating = seatingPreset(library.chairs);
  const chair = singleChairPreset(library.chairs);
  const builtIn = OBJECT_PRESETS.map((p) => (p.id === seating.id ? seating : p.id === chair.id ? chair : p));
  return [...builtIn, ...library.furniture.map(furniturePreset)];
}
