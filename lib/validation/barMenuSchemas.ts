import { z } from "zod";
import { savedBySchema } from "@/lib/validation/userSchemas";
import * as limits from "@/lib/validation/limits";
import { BAR_MENU_JSON_SCHEMA_VERSION } from "@/types/barMenu";

const id = z.string().min(1).max(200);
const name = z.string().max(limits.MAX_BAR_NAME_CHARS);
const pence = z.number().int().min(0).max(limits.MAX_BAR_PRICE_PENCE);

export const barPriceTierSchema = z.object({ id, name });

export const barPortionSchema = z.object({ id, label: z.string().max(limits.MAX_BAR_PORTION_LABEL_CHARS) });

export const barCategorySchema = z.object({
  id,
  title: name,
  portions: z.array(barPortionSchema).min(1).max(limits.MAX_BAR_PORTIONS)
});

export const barProductSchema = z.object({
  id,
  name,
  categoryId: id,
  prices: z.record(id, z.record(id, pence))
});

/** Lists and references are checked together: every product must sit in a real category, ids must be unique. */
const bankContents = z
  .object({
    tiers: z.array(barPriceTierSchema).max(limits.MAX_BAR_TIERS),
    categories: z.array(barCategorySchema).max(limits.MAX_BAR_CATEGORIES),
    products: z.array(barProductSchema).max(limits.MAX_BAR_PRODUCTS)
  })
  .superRefine((bank, ctx) => {
    const unique = (ids: string[], path: string) => {
      if (new Set(ids).size !== ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message: `Duplicate ${path} id.` });
    };
    unique(bank.tiers.map((t) => t.id), "tiers");
    unique(bank.categories.map((c) => c.id), "categories");
    unique(bank.products.map((p) => p.id), "products");
    const categoryIds = new Set(bank.categories.map((c) => c.id));
    bank.products.forEach((product, i) => {
      if (!categoryIds.has(product.categoryId)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["products", i, "categoryId"], message: "Unknown category." });
      }
    });
  });

export const barProductBankSchema = z.intersection(
  z.object({ revision: z.number().int().min(0), updatedAt: z.string().max(80) }),
  bankContents
);

/** A bank save: the contents plus the revision the editor started from. */
export const barProductBankPutSchema = z.intersection(z.object({ baseRevision: z.number().int().min(0) }), bankContents);

const selectionFields = {
  tierId: id,
  productIds: z.array(id).max(limits.MAX_BAR_PRODUCTS),
  hiddenPortions: z.record(id, z.array(id).max(limits.MAX_BAR_PORTIONS)),
  heading: z.string().max(limits.MAX_BAR_HEADING_CHARS),
  footerNote: z.string().max(limits.MAX_BAR_FOOTER_NOTE_CHARS),
  displayBackgroundKey: z.string().min(1).max(512).nullable()
};

const snapshotSchema = z.record(id, z.object({ name, prices: z.record(id, pence) }));

export const barMenuSavedFileSchema = z.object({
  ...selectionFields,
  schemaVersion: z.literal(BAR_MENU_JSON_SCHEMA_VERSION),
  savedAt: z.string().min(1).max(80),
  savedBy: savedBySchema.optional(),
  name: z.string().min(1).max(limits.MAX_BAR_SAVED_NAME_CHARS),
  tierName: name,
  snapshot: snapshotSchema
});

export const barMenuSavePutBodySchema = z.object({
  ...selectionFields,
  id: id.optional(),
  name: z.string().min(1).max(limits.MAX_BAR_SAVED_NAME_CHARS),
  tierName: name,
  snapshot: snapshotSchema
});

const printableSectionSchema = z.object({
  title: name,
  columns: z.array(z.string().max(limits.MAX_BAR_PORTION_LABEL_CHARS)).min(1).max(limits.MAX_BAR_PORTIONS),
  rows: z
    .array(z.object({ name, prices: z.array(z.string().max(20).nullable()).max(limits.MAX_BAR_PORTIONS) }))
    .max(limits.MAX_BAR_PRODUCTS)
});

export const barMenuGenerateBodySchema = z.object({
  menu: z.object({
    heading: z.string().max(limits.MAX_BAR_HEADING_CHARS),
    footerNote: z.string().max(limits.MAX_BAR_FOOTER_NOTE_CHARS),
    sections: z.array(printableSectionSchema).max(limits.MAX_BAR_CATEGORIES)
  }),
  displayBackgroundKey: z.string().min(1).max(512).nullable().optional()
});
