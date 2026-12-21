import { z } from "zod";
import { profileIdSchema } from "@/lib/validation/layoutSchemas";
import { optionalSignageVenueLabelField, signageThemeSchema, venueSignageSlotSchema } from "@/lib/validation/signageSchemas";
import { photoAnnotationsSchema } from "@/lib/validation/photoAnnotationSchemas";
import * as limits from "@/lib/validation/limits";
import { VENUE_PHOTO_KEY_PATTERN } from "@/lib/venues/photoKey";

/** Venue ids: filename- and key-safe. New venues get a UUID; venues from older signage profiles keep theirs. */
export const venueIdSchema = profileIdSchema;

const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .optional()
    .transform((s) => (s && s.trim() ? s.trim() : undefined));

export const venueFieldSchema = z.object({
  id: z.string().min(1).max(100),
  label: z.string().trim().max(100),
  value: z.string().max(2_000)
});

/** Rows with neither a label nor a value are dropped; nothing is mandatory. */
const venueFieldsSchema = z
  .array(venueFieldSchema)
  .max(100)
  .transform((fields) => fields.filter((f) => f.label.trim() || f.value.trim()).map((f) => ({ ...f, value: f.value.trim() })));

export const venuePhotoSchema = z.object({
  id: z.string().min(1).max(100),
  key: z.string().regex(VENUE_PHOTO_KEY_PATTERN, "Invalid photo."),
  caption: optionalText(200),
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
  annotations: photoAnnotationsSchema
});

/**
 * Far more than the page lets you add (MAX_VENUE_PHOTOS and MAX_ROOM_PHOTOS in `lib/venues/photoFile.ts`):
 * merging rooms or venues adds their photos together, and the result still has to save.
 */
const photosSchema = z.array(venuePhotoSchema).max(500, "At most 500 photos.").optional();

export const venueRoomDetailsSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1, "Give every room a name.").max(200),
  notes: optionalText(5_000),
  fields: venueFieldsSchema,
  photos: photosSchema,
  copyOf: z.string().max(100).optional(),
  /** Added on the page since it loaded. A room the page knew but that's no longer stored was combined or merged away. */
  added: z.boolean().optional()
});

const venueDetailsSchema = z.object({
  name: z.string().trim().min(1, "Give the venue a name.").max(200),
  logoKey: z.string().max(500).nullable().optional(),
  address: optionalText(1_000),
  phone: optionalText(100),
  email: optionalText(200),
  notes: optionalText(10_000),
  fields: venueFieldsSchema,
  photos: photosSchema,
  rooms: z.array(venueRoomDetailsSchema).max(200)
});

export const venueDetailsUpdateSchema = venueDetailsSchema.extend({
  /** The details as the page loaded them: what's no different is left as stored. */
  base: venueDetailsSchema.optional(),
  /**
   * Rooms the user removed. Only these are deleted: a stored room missing from `rooms` for any other
   * reason (say, one another tool added after the page loaded) is kept.
   */
  removedRoomIds: z.array(z.string().min(1).max(100)).max(200).default([])
});

export const venueCreateSchema = z.object({
  name: z.string().trim().min(1, "Give the venue a name.").max(200),
  logoKey: z.string().max(500).nullable().optional()
});

const optionalLogoKey = optionalText(512);

export const venueSignagePackSchema = z
  .object({
    slots: z.array(venueSignageSlotSchema).min(1).max(200),
    theme: signageThemeSchema,
    venueLabel: optionalSignageVenueLabelField,
    subVenueLabel: optionalSignageVenueLabelField,
    clientLogoKey: optionalLogoKey
  })
  .refine((pack) => pack.slots.reduce((sum, slot) => sum + slot.count, 0) <= limits.MAX_SIGNAGE_PAGES_PER_REQUEST, {
    message: `A sign pack can contain at most ${limits.MAX_SIGNAGE_PAGES_PER_REQUEST} signs in total.`,
    path: ["slots"]
  });
