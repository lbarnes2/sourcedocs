import { FireExtinguisher, Plug, Truck } from "lucide";
import type { LucideIconNode } from "@/lib/pdf/lucideIconPath";
import { signSymbolNode } from "@/lib/signage/symbols";

/**
 * Symbols for marking up venue photos: the things worth pointing out on a site visit. Each prints as a
 * solid badge with its pictogram on it. Same 24×24 stroked pictograms as signs, and mostly the same ones.
 */

/** Running figure heading through a doorway, after the ISO 7010 emergency exit sign. */
const FIRE_EXIT: LucideIconNode = [
  ["path", { d: "M14.5 3H21v18h-6.5" }],
  ["circle", { cx: 11, cy: 4.6, r: 1.2 }],
  ["path", { d: "M10 8.6 8.6 13.4" }],
  ["path", { d: "M4.4 11.2 6.4 8.4 10 8.2 12.4 11.2 15.4 11.2" }],
  ["path", { d: "M8.6 13.4 12 15.8 11.4 20.4" }],
  ["path", { d: "M8.6 13.4 7 17.4 2.8 17.6" }]
];

/** A round table from above, with its chairs. */
const TABLE: LucideIconNode = [
  ["circle", { cx: 12, cy: 12, r: 4.6 }],
  ["circle", { cx: 19.9, cy: 16.5, r: 1.1 }],
  ["circle", { cx: 12, cy: 21.1, r: 1.1 }],
  ["circle", { cx: 4.1, cy: 16.5, r: 1.1 }],
  ["circle", { cx: 4.1, cy: 7.4, r: 1.1 }],
  ["circle", { cx: 12, cy: 2.9, r: 1.1 }],
  ["circle", { cx: 19.9, cy: 7.4, r: 1.1 }]
];

/** `color`: always printed in this colour, as people expect of it. */
type SymbolDef = { label: string; node: LucideIconNode; color?: string };

const DEFS = {
  fireExit: { label: "Fire exit", node: FIRE_EXIT, color: "#00803f" },
  extinguisher: { label: "Extinguisher", node: FireExtinguisher as LucideIconNode },
  firstAid: { label: "First aid", node: signSymbolNode("firstAid") },
  door: { label: "Door", node: signSymbolNode("doorOpen") },
  doorLocked: { label: "Locked door", node: signSymbolNode("doorLocked") },
  noEntry: { label: "No entry", node: signSymbolNode("ban") },
  loading: { label: "Loading", node: Truck as LucideIconNode },
  parking: { label: "Parking", node: signSymbolNode("parking") },
  accessible: { label: "Accessible", node: signSymbolNode("accessible") },
  power: { label: "Power", node: Plug as LucideIconNode },
  wifi: { label: "Wi-Fi", node: signSymbolNode("wifi") },
  table: { label: "Table", node: TABLE },
  bar: { label: "Bar", node: signSymbolNode("bar") },
  food: { label: "Food", node: signSymbolNode("food") },
  music: { label: "Music", node: signSymbolNode("music") },
  registration: { label: "Guests", node: signSymbolNode("registration") },
  cloakroom: { label: "Cloakroom", node: signSymbolNode("cloakroom") },
  toilet: { label: "Toilet", node: signSymbolNode("toilet") },
  trip: { label: "Trip / step", node: signSymbolNode("tripHazard") },
  warning: { label: "Warning", node: signSymbolNode("warning") }
} satisfies Record<string, SymbolDef>;

export type AnnotationSymbolId = keyof typeof DEFS;

export const ANNOTATION_SYMBOL_IDS = Object.keys(DEFS) as [AnnotationSymbolId, ...AnnotationSymbolId[]];

export function annotationSymbol(id: AnnotationSymbolId): SymbolDef {
  return DEFS[id];
}
