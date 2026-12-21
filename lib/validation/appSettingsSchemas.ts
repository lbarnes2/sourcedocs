import { z } from "zod";
import { MAX_FURNITURE_ITEMS, MAX_FURNITURE_SEATS, MAX_FURNITURE_SIZE_M } from "@/lib/floorplans/furniture";
import { MAX_CHAIR_TYPES } from "@/lib/floorplans/seating";
import { MAX_POSTER_MARGIN, clampPosterMargins } from "@/lib/displayBackgrounds/margins";
import { MAX_FIELD_LABEL_CHARS, MAX_FIELD_LABELS, cleanFieldLabels } from "@/lib/venues/fieldLabels";

/** A list of suggested detail labels: tidied (no blanks or repeats) as it's saved. */
const fieldLabelsSchema = z.array(z.string().max(MAX_FIELD_LABEL_CHARS)).max(MAX_FIELD_LABELS).transform(cleanFieldLabels).nullable();

const metres = z.number().finite().min(0.05).max(MAX_FURNITURE_SIZE_M);

export const furnitureItemSchema = z.object({
  id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(60),
  kind: z.enum(["table", "item"]),
  shape: z.enum(["rect", "round"]),
  widthM: metres,
  depthM: metres,
  seats: z.number().int().min(0).max(MAX_FURNITURE_SEATS),
  seatsOneSide: z.boolean().optional(),
  fill: z.union([z.string().regex(/^#[0-9a-fA-F]{6}$/), z.literal("none")]).optional(),
  floor: z.boolean().optional(),
  showName: z.boolean().optional()
});

export const chairTypeSchema = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(40),
  widthM: z.number().finite().min(0.1).max(2),
  depthM: z.number().finite().min(0.1).max(2)
});

const posterMargin = z.number().finite().min(0).max(MAX_POSTER_MARGIN);
export const posterMarginsSchema = z
  .object({ top: posterMargin, right: posterMargin, bottom: posterMargin, left: posterMargin })
  .transform(clampPosterMargins);

export const appSettingsSchema = z.object({
  contactPhone: z.string().max(100).transform((s) => s.trim()),
  contactWebsites: z.string().max(300).transform((s) => s.trim()),
  defaultDisplayBackgroundKey: z.string().min(1).max(512),
  defaultSignBackgroundKey: z.string().min(1).max(512).nullable(),
  posterMargins: z
    .record(z.string().min(1).max(512), posterMarginsSchema)
    .refine((m) => Object.keys(m).length <= 500, "Too many posters."),
  mazemap: z
    .object({
      link: z.string().trim().min(1).max(1_000),
      config: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/).optional(),
      campuses: z.array(z.object({ id: z.number().int().positive(), name: z.string().trim().min(1).max(200) })).min(1).max(100)
    })
    .nullable(),
  furniture: z.array(furnitureItemSchema).max(MAX_FURNITURE_ITEMS).nullable(),
  chairs: z.array(chairTypeSchema).min(1).max(MAX_CHAIR_TYPES).nullable(),
  venueFieldLabels: fieldLabelsSchema,
  roomFieldLabels: fieldLabelsSchema
});

/** One save from the Settings page: the settings to change, and what each was when the page last saw it. */
export const appSettingsPatchSchema = z.object({
  changes: appSettingsSchema.partial(),
  base: z.record(z.string(), z.unknown())
});
