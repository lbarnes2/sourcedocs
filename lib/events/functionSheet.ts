/**
 * Gathers what an event's function sheet prints: the event, where it is, and what its linked documents
 * say (guest numbers and dietary needs, menus, floorplans). Everything is read as saved now, so the sheet
 * is always current. A linked document that's gone or can't be read is named rather than failing the sheet.
 */
import { ALLERGENS, isDetailedAllergen, subtypeCellLabels } from "@/lib/buffetMenu/allergens";
import { flattenForDisplayMenu } from "@/lib/buffetMenu/flattenMenu";
import { getSavedBuffetMenu } from "@/lib/buffetMenu/savedR2";
import { buildPrintableBarMenu } from "@/lib/barMenu/menu";
import { getBarProductBank, getSavedBarMenu } from "@/lib/barMenu/store";
import { applyDishShortOverridesToGuests } from "@/lib/dish/applyOverrides";
import { buildKitchenSummary, type KitchenSummaryData } from "@/lib/docs/kitchenSummary";
import { buildEventModel } from "@/lib/event/model";
import { applySetMenu } from "@/lib/event/setMenu";
import { formatTableLabel } from "@/lib/event/tableLabel";
import { toTitleCaseName } from "@/lib/event/titleCase";
import { eventPlace } from "@/lib/events/place";
import { getFloorplan } from "@/lib/floorplans/store";
import { loadPlanVenues, loadTableGuests } from "@/lib/floorplans/printExtras";
import { renderFloorplanDocumentPdf } from "@/lib/pdf/floorplanDocumentRender";
import { getProject } from "@/lib/projects/store";
import { listVenues } from "@/lib/venues/store";
import type { BuffetMenuItem, EventDocumentLink, EventRecord, Venue, VenueRoom } from "@/types";
import type { PrintableBarMenu } from "@/types/barMenu";

export interface FunctionSheetNumbers {
  name: string;
  guests: number;
  tables: number;
  summary: KitchenSummaryData;
  /** Guests with a dietary requirement, in table order. */
  dietaryGuests: Array<{ name: string; table: string; requirement: string }>;
}

export type FunctionSheetBuffetLine =
  | { kind: "category"; title: string }
  | { kind: "item"; title: string; suitable: string; allergens: string };

export interface FunctionSheetData {
  event: EventRecord;
  venue: Venue | null;
  /** The event's rooms, as the venue stands now. */
  rooms: VenueRoom[];
  numbers: FunctionSheetNumbers[];
  buffetMenus: Array<{ name: string; lines: FunctionSheetBuffetLine[] }>;
  barMenus: Array<{ name: string; menu: PrintableBarMenu }>;
  /** Each linked floorplan printed as it prints from Floorplans, appended at the end. */
  floorplans: Array<{ name: string; pdf: Uint8Array }>;
  /** Linked documents that couldn't be found or read, e.g. "Floorplan “Main hall”". */
  missing: string[];
}

const KIND_LABEL: Record<EventDocumentLink["kind"], string> = {
  banqueting: "Banqueting project",
  floorplan: "Floorplan",
  buffetMenu: "Buffet menu",
  barMenu: "Bar menu"
};

/** "Gluten (Wheat, Barley), Milk" */
export function allergenText(item: BuffetMenuItem): string {
  return ALLERGENS.filter((a) => item.allergens[a.id])
    .map((a) => {
      const types = isDetailedAllergen(a.id) ? subtypeCellLabels(a.id, item.allergenDetail?.[a.id]).map((t) => t.label) : [];
      return types.length ? `${a.shortLabel} (${types.join(", ")})` : a.shortLabel;
    })
    .join(", ");
}

async function numbersOf(link: EventDocumentLink): Promise<FunctionSheetNumbers | null> {
  const project = await getProject(link.id);
  if (!project) return null;
  // The guests as the banqueting documents print them: set menu filled in, dish names shortened.
  let guests = applyDishShortOverridesToGuests(applySetMenu(project.guests, project.setMenu), project.dishNameOverrides ?? {});
  if (project.normalizeGuestNamesToTitleCase) guests = guests.map((g) => ({ ...g, name: toTitleCaseName(g.name) }));
  const model = buildEventModel(guests);
  const dietaryGuests = model.tableOrder.flatMap((table) =>
    (model.byTable[table] ?? [])
      .filter((g) => g.dietaryNormalized.length)
      .map((g) => ({ name: g.name, table: formatTableLabel(table), requirement: g.dietaryNormalized.join(", ") }))
  );
  return { name: project.name, guests: model.guests.length, tables: model.tableOrder.length, summary: buildKitchenSummary(model), dietaryGuests };
}

async function buffetOf(link: EventDocumentLink): Promise<FunctionSheetData["buffetMenus"][number] | null> {
  const saved = await getSavedBuffetMenu(link.id);
  if (!saved) return null;
  const lines = flattenForDisplayMenu(saved.menu).map((line): FunctionSheetBuffetLine =>
    line.kind === "category"
      ? line
      : { kind: "item", title: line.title, suitable: line.item.vegan ? "VE" : line.item.vegetarian ? "V" : "", allergens: allergenText(line.item) }
  );
  return { name: saved.name, lines };
}

async function floorplanOf(link: EventDocumentLink): Promise<FunctionSheetData["floorplans"][number] | null> {
  const doc = await getFloorplan(link.id);
  if (!doc) return null;
  const tableGuests = await loadTableGuests(doc.projectId);
  const { roomNames, roomFloors } = await loadPlanVenues(doc);
  return { name: doc.name, pdf: await renderFloorplanDocumentPdf(doc, { tableGuests, roomNames, roomFloors }) };
}

/** Reads one linked document; null when it's gone or unreadable. */
async function attempt<T>(load: () => Promise<T | null>): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    console.warn("Function sheet: couldn't read a linked document", error);
    return null;
  }
}

export async function loadFunctionSheet(event: EventRecord): Promise<FunctionSheetData> {
  const venues = event.venueId || event.roomIds.length ? await listVenues() : [];
  const place = eventPlace(event, venues);
  const data: FunctionSheetData = {
    event,
    venue: place?.venue ?? null,
    rooms: place?.rooms ?? [],
    numbers: [],
    buffetMenus: [],
    barMenus: [],
    floorplans: [],
    missing: []
  };
  const needsBank = event.links.some((l) => l.kind === "barMenu");
  const bank = needsBank ? await attempt(getBarProductBank) : null;

  // In the order they were linked, which is the order the event page lists them.
  for (const link of event.links) {
    let found = false;
    if (link.kind === "banqueting") {
      const numbers = await attempt(() => numbersOf(link));
      if (numbers) data.numbers.push(numbers);
      found = Boolean(numbers);
    } else if (link.kind === "buffetMenu") {
      const menu = await attempt(() => buffetOf(link));
      if (menu) data.buffetMenus.push(menu);
      found = Boolean(menu);
    } else if (link.kind === "barMenu") {
      const saved = bank ? await attempt(() => getSavedBarMenu(link.id)) : null;
      if (saved && bank) data.barMenus.push({ name: saved.name, menu: buildPrintableBarMenu(bank, saved) });
      found = Boolean(saved && bank);
    } else {
      const plan = await attempt(() => floorplanOf(link));
      if (plan) data.floorplans.push(plan);
      found = Boolean(plan);
    }
    if (!found) data.missing.push(`${KIND_LABEL[link.kind]} “${link.name}”`);
  }
  return data;
}
