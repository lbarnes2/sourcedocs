import { z } from "zod";
import { savedBySchema } from "@/lib/validation/userSchemas";
import {
  ALLERGEN_IDS,
  GLUTEN_CEREAL_IDS,
  TREE_NUT_IDS,
  type AllergenId,
  normalizeAllergenDetail
} from "@/lib/buffetMenu/allergens";
import { BUFFET_MENU_JSON_SCHEMA_VERSION } from "@/types/buffetMenu";
import * as limits from "@/lib/validation/limits";

const optionalKey = z.string().max(512).optional().nullable();

const allergenMapSchema: z.ZodType<Record<AllergenId, boolean>> = z
  .object(
    Object.fromEntries(ALLERGEN_IDS.map((id) => [id, z.boolean()])) as Record<AllergenId, z.ZodBoolean>
  )
  .strict() as z.ZodType<Record<AllergenId, boolean>>;

const allergenNoteSchema = z.string().max(limits.MAX_BUFFET_ALLERGEN_NOTE_CHARS).optional();

const allergenDetailSchema = z
  .object({
    gluten: z
      .object({
        types: z.array(z.enum(GLUTEN_CEREAL_IDS)).max(GLUTEN_CEREAL_IDS.length),
        glutenFreeOats: z.boolean().optional(),
        note: allergenNoteSchema
      })
      .strict()
      .optional(),
    nuts: z
      .object({
        types: z.array(z.enum(TREE_NUT_IDS)).max(TREE_NUT_IDS.length),
        note: allergenNoteSchema
      })
      .strict()
      .optional()
  })
  .strict();

export const buffetCategorySchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string().min(0).max(limits.MAX_BUFFET_CATEGORY_TITLE_CHARS)
});

export const buffetItemSchema = z
  .object({
    id: z.string().min(1).max(200),
    title: z.string().min(0).max(limits.MAX_BUFFET_ITEM_TITLE_CHARS),
    categoryId: z.string().min(1).max(200).nullable(),
    allergens: allergenMapSchema,
    allergenDetail: allergenDetailSchema.optional(),
    vegetarian: z.boolean(),
    vegan: z.boolean()
  })
  .transform((row) => {
    const vegan = row.vegan;
    const { allergenDetail, ...rest } = row;
    const detail = normalizeAllergenDetail(row.allergens, allergenDetail);
    return {
      ...rest,
      ...(detail ? { allergenDetail: detail } : {}),
      vegetarian: vegan ? true : row.vegetarian
    };
  });

export const buffetMenuStateSchema = z
  .object({
    categories: z.array(buffetCategorySchema).max(limits.MAX_BUFFET_CATEGORIES),
    items: z.array(buffetItemSchema).max(limits.MAX_BUFFET_MENU_ITEMS)
  })
  .superRefine((val, ctx) => {
    const catIds = new Set(val.categories.map((c) => c.id));
    for (const [i, it] of val.items.entries()) {
      if (it.categoryId && !catIds.has(it.categoryId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["items", i, "categoryId"],
          message: "categoryId must reference an existing category or be null"
        });
      }
    }
  });

const buffetExportModeSchema = z.enum(["zip", "display", "matrix", "labels", "labelsA7"]);

export const buffetMenuGenerateBodySchema = z.object({
  menu: buffetMenuStateSchema,
  venueLogoKey: optionalKey,
  venueLogoDataUrl: z.string().max(limits.MAX_DATA_URL_CHARS).optional(),
  /** Display menu background; omitted or blank = the default chosen on the Settings page. */
  displayBackgroundKey: optionalKey,
  /** Small print for the foot of the allergen matrix; omitted or blank = none. */
  allergenStatement: z.string().max(limits.MAX_BUFFET_ALLERGEN_STATEMENT_CHARS).optional(),
  /** Omitted or `"zip"`: return a ZIP of all PDFs; otherwise a single PDF (`"labels"` = A6, `"labelsA7"` = A7). */
  export: buffetExportModeSchema.optional().default("zip")
});

export const buffetMenuSavedFileSchema = z.object({
  schemaVersion: z.literal(BUFFET_MENU_JSON_SCHEMA_VERSION),
  savedAt: z.string().min(1).max(80),
  savedBy: savedBySchema.optional(),
  name: z.string().min(1).max(limits.MAX_BUFFET_SAVED_NAME_CHARS),
  venueLogoKey: z.string().min(1).max(512).nullable(),
  /** Absent in menus saved before backgrounds could be chosen; null = use the default. */
  displayBackgroundKey: z.string().min(1).max(512).nullable().optional(),
  menu: buffetMenuStateSchema
});

export const buffetMenuSavePutBodySchema = z.object({
  id: z.string().min(1).max(200).optional(),
  name: z.string().min(1).max(limits.MAX_BUFFET_SAVED_NAME_CHARS),
  venueLogoKey: z.union([z.string().min(1).max(512), z.null()]).optional(),
  displayBackgroundKey: z.union([z.string().min(1).max(512), z.null()]).optional(),
  menu: buffetMenuStateSchema
});

export const buffetMenuSettingsSchema = z.object({
  allergenStatement: z.string().max(limits.MAX_BUFFET_ALLERGEN_STATEMENT_CHARS),
  showAllergenStatement: z.boolean()
});
