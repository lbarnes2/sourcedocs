import type {
  BarMenuSavedFile,
  BarMenuSelection,
  BarProduct,
  BarProductBank,
  BarProductSnapshot,
  PrintableBarMenu
} from "@/types/barMenu";

export function newBarId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `b-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function emptyBarBank(): BarProductBank {
  return { revision: 0, updatedAt: "", tiers: [], categories: [], products: [] };
}

/** 475 → "£4.75". */
export function formatPence(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

/** "4.75", "£4.75", "4" → pence; "" → null (not sold); anything else → undefined (invalid). */
export function parsePriceInput(text: string): number | null | undefined {
  const t = text.trim().replace(/^£/, "").replace(/,/g, "").trim();
  if (!t) return null;
  if (!/^\d{0,4}(\.\d{0,2})?$/.test(t) || t === ".") return undefined;
  return Math.round(Number(t) * 100);
}

export function priceInputText(pence: number | undefined): string {
  return pence === undefined ? "" : (pence / 100).toFixed(2);
}

/** Portions of a category this menu prints. */
export function visiblePortions(bank: BarProductBank, selection: BarMenuSelection, categoryId: string) {
  const category = bank.categories.find((c) => c.id === categoryId);
  if (!category) return [];
  const hidden = new Set(selection.hiddenPortions[categoryId] ?? []);
  return category.portions.filter((p) => !hidden.has(p.id));
}

/** Selected products in print order (bank category order, then bank product order). */
export function selectedProducts(bank: BarProductBank, selection: BarMenuSelection): BarProduct[] {
  const chosen = new Set(selection.productIds);
  const out: BarProduct[] = [];
  for (const category of bank.categories) {
    for (const product of bank.products) {
      if (product.categoryId === category.id && chosen.has(product.id)) out.push(product);
    }
  }
  return out;
}

/** Turns the bank + a menu's choices into text ready to draw. Categories with nothing selected are left out. */
export function buildPrintableBarMenu(bank: BarProductBank, selection: BarMenuSelection): PrintableBarMenu {
  const chosen = new Set(selection.productIds);
  const sections: PrintableBarMenu["sections"] = [];
  for (const category of bank.categories) {
    const products = bank.products.filter((p) => p.categoryId === category.id && chosen.has(p.id) && p.name.trim());
    const portions = visiblePortions(bank, selection, category.id);
    if (!products.length || !portions.length) continue;
    sections.push({
      title: category.title.trim(),
      columns: portions.map((p) => p.label.trim()),
      rows: products.map((product) => {
        const prices = product.prices[selection.tierId] ?? {};
        return {
          name: product.name.trim(),
          prices: portions.map((p) => (prices[p.id] === undefined ? null : formatPence(prices[p.id]!)))
        };
      })
    });
  }
  return { heading: selection.heading.trim(), footerNote: selection.footerNote.trim(), sections };
}

/** What each selected product prints as today, stored with a saved menu. */
export function snapshotBarMenu(bank: BarProductBank, selection: BarMenuSelection): Record<string, BarProductSnapshot> {
  const out: Record<string, BarProductSnapshot> = {};
  for (const product of selectedProducts(bank, selection)) {
    out[product.id] = { name: product.name, prices: { ...(product.prices[selection.tierId] ?? {}) } };
  }
  return out;
}

/** Problems a menu would print with: products with no price in any shown portion at this tier. */
export function unpricedProducts(bank: BarProductBank, selection: BarMenuSelection): BarProduct[] {
  return selectedProducts(bank, selection).filter((product) => {
    const prices = product.prices[selection.tierId] ?? {};
    return !visiblePortions(bank, selection, product.categoryId).some((p) => prices[p.id] !== undefined);
  });
}

/**
 * Plain-English list of what changed in the bank since a menu was saved: prices, names, removed products
 * and a removed tier. Empty when the menu would print exactly as it did.
 */
export function barMenuChanges(bank: BarProductBank, saved: BarMenuSavedFile): string[] {
  const changes: string[] = [];
  if (!bank.tiers.some((t) => t.id === saved.tierId)) {
    changes.push(`The "${saved.tierName}" price tier no longer exists — choose another tier.`);
    return changes;
  }
  const portionLabel = (categoryId: string, portionId: string) =>
    bank.categories.find((c) => c.id === categoryId)?.portions.find((p) => p.id === portionId)?.label.trim() || "price";
  for (const productId of saved.productIds) {
    const before = saved.snapshot[productId];
    const product = bank.products.find((p) => p.id === productId);
    if (!product) {
      if (before) changes.push(`${before.name} was removed from the product bank.`);
      continue;
    }
    if (!before) continue;
    const label = product.name.trim() || before.name;
    if (before.name.trim() !== product.name.trim()) changes.push(`${before.name} is now called ${product.name}.`);
    const now = product.prices[saved.tierId] ?? {};
    const portionIds = new Set([...Object.keys(before.prices), ...Object.keys(now)]);
    for (const portionId of portionIds) {
      const a = before.prices[portionId];
      const b = now[portionId];
      if (a === b) continue;
      const portion = portionLabel(product.categoryId, portionId);
      if (a === undefined) changes.push(`${label} (${portion}): now ${formatPence(b!)}.`);
      else if (b === undefined) changes.push(`${label} (${portion}): ${formatPence(a)} price removed.`);
      else changes.push(`${label} (${portion}): ${formatPence(a)} → ${formatPence(b)}.`);
    }
  }
  return changes;
}
