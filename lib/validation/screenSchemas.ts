import { z } from "zod";
import { SCREEN_CODE_PATTERN, SCREEN_IMAGE_KEY_PATTERN } from "@/lib/screens/code";

export const MAX_SCREEN_NAME_CHARS = 80;
export const MAX_SCREEN_CONTENT_TITLE_CHARS = 200;
export const MAX_SCREENS = 200;

export const screenRotationSchema = z.union([z.literal(0), z.literal(90), z.literal(270)]);

const screenNameSchema = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1, "Give the screen a name.").max(MAX_SCREEN_NAME_CHARS));

const venueIdSchema = z.string().min(1).max(100);

export const screenContentSchema = z.object({
  imageKey: z.string().regex(SCREEN_IMAGE_KEY_PATTERN),
  title: z.string().max(MAX_SCREEN_CONTENT_TITLE_CHARS),
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
  publishedAt: z.string().max(40)
});

export const signageScreenSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(MAX_SCREEN_NAME_CHARS),
  code: z.string().regex(SCREEN_CODE_PATTERN),
  venueId: venueIdSchema.optional(),
  rotation: screenRotationSchema,
  content: screenContentSchema.nullable(),
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40)
});

export const signageScreenListSchema = z.array(signageScreenSchema).max(MAX_SCREENS);

export const createScreenSchema = z.object({
  name: screenNameSchema,
  venueId: venueIdSchema.nullish(),
  rotation: screenRotationSchema.default(0)
});

export const updateScreenSchema = z.object({
  name: screenNameSchema.optional(),
  /** `null` takes the screen out of its venue. */
  venueId: venueIdSchema.nullish(),
  rotation: screenRotationSchema.optional(),
  /** `null` clears the screen (it shows its name and "waiting"). */
  content: z.null().optional(),
  /** Give the screen a new link; the old one stops working straight away. */
  newCode: z.literal(true).optional()
});

/** The form fields that come with an uploaded picture. */
export const publishScreenFieldsSchema = z.object({
  screenIds: z.array(z.string().uuid()).min(1, "Choose at least one screen.").max(MAX_SCREENS),
  /** Only a label for the management page, so a long one (venue › room, event, sign message) is cut short rather than refused. */
  title: z
    .string()
    .transform((s) => {
      const t = s.trim();
      return t.length > MAX_SCREEN_CONTENT_TITLE_CHARS ? `${t.slice(0, MAX_SCREEN_CONTENT_TITLE_CHARS - 1)}…` : t;
    })
    .pipe(z.string().min(1, "Give the picture a title.")),
  width: z.coerce.number().int().positive().max(20_000),
  height: z.coerce.number().int().positive().max(20_000)
});
