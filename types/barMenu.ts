import type { SavedBy } from "./auth";
/** A price list, e.g. "Student", "Standard" or "Corporate". Every product can have its own prices per tier. */
export type BarPriceTier = {
  id: string;
  name: string;
};

/** A serving size sold in a category, e.g. "Pint", "½ Pint", "125ml", "Bottle", or just "Price". */
export type BarPortion = {
  id: string;
  label: string;
};

/** A menu section. Its portions print as aligned price columns, in this order. */
export type BarCategory = {
  id: string;
  title: string;
  portions: BarPortion[];
};

/** Prices in pence: tier id → portion id → price. A missing entry means "not sold in that portion at that tier". */
export type BarPriceTable = Record<string, Record<string, number>>;

export type BarProduct = {
  id: string;
  name: string;
  categoryId: string;
  prices: BarPriceTable;
};

/** The shared product bank every bar menu is built from. Products print in bank order within their category. */
export type BarProductBank = {
  /** Goes up by one on every save, so a save made from an out-of-date copy can be refused. */
  revision: number;
  updatedAt: string;
  tiers: BarPriceTier[];
  categories: BarCategory[];
  products: BarProduct[];
};

/** What a product printed as when its menu was saved, for "prices have changed" alerts. */
export type BarProductSnapshot = {
  name: string;
  /** portion id → pence, for the menu's tier. */
  prices: Record<string, number>;
};

export const BAR_MENU_JSON_SCHEMA_VERSION = 1 as const;

export type BarMenuSelection = {
  tierId: string;
  /** Selected products; printed order comes from the bank. */
  productIds: string[];
  /** Category id → portion ids switched off on this menu (e.g. no bottles). */
  hiddenPortions: Record<string, string[]>;
  /** Optional heading above the list, e.g. "Bar menu". */
  heading: string;
  /** Optional small print below the list, e.g. "Card payments only". */
  footerNote: string;
  /** Display menu background; null = the Settings page default. */
  displayBackgroundKey: string | null;
};

export type BarMenuSavedFile = BarMenuSelection & {
  schemaVersion: typeof BAR_MENU_JSON_SCHEMA_VERSION;
  savedAt: string;
  /** Absent on saves made before accounts existed. */
  savedBy?: SavedBy;
  name: string;
  /** Tier name when saved, so a deleted tier can still be named in the alert. */
  tierName: string;
  /** product id → what it printed as when saved. */
  snapshot: Record<string, BarProductSnapshot>;
};

/** A menu ready to draw: everything resolved to text. */
export type PrintableBarSection = {
  title: string;
  /** Column headings, one per visible portion. */
  columns: string[];
  rows: Array<{ name: string; prices: Array<string | null> }>;
};

export type PrintableBarMenu = {
  heading: string;
  footerNote: string;
  sections: PrintableBarSection[];
};
