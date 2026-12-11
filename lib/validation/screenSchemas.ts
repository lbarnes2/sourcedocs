import { z } from "zod";
import { SCREEN_CODE_PATTERN, SCREEN_IMAGE_KEY_PATTERN } from "@/lib/screens/code";

export const MAX_SCREEN_NAME_CHARS = 80;
export const MAX_SCREEN_CONTENT_TITLE_CHARS = 200;
export const MAX_SCREENS = 200;
export const MAX_SLIDES_PER_SCREEN = 50;
export const MIN_SLIDE_SECONDS = 3;
export const MAX_SLIDE_SECONDS = 600;
export const DEFAULT_SLIDE_SECONDS = 10;

export const screenRotationSchema = z.union([z.literal(0), z.literal(90), z.literal(270)]);

const screenNameSchema = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1, "Give the screen a name.").max(MAX_SCREEN_NAME_CHARS));

const venueIdSchema = z.string().min(1).max(100);

const slideIdSchema = z.string().uuid();

export const screenSlideSchema = z.object({
  id: slideIdSchema,
  imageKey: z.string().regex(SCREEN_IMAGE_KEY_PATTERN),
  title: z.string().max(MAX_SCREEN_CONTENT_TITLE_CHARS),
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
  publishedAt: z.string().max(40)
});

export const slideSecondsSchema = z.number().int().min(MIN_SLIDE_SECONDS).max(MAX_SLIDE_SECONDS);

/**
 * Screens saved before slide shows had one `content` picture (or null). It becomes the only slide,
 * with an id taken from its picture key so it stays the same every time the list is read.
 */
function upgradeStoredScreen(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || "slides" in raw) return raw;
  const { content, ...rest } = raw as { content?: { imageKey?: unknown } | null };
  const key = typeof content?.imageKey === "string" ? content.imageKey : "";
  const id = key.match(/([a-f0-9-]{36})\.(png|jpg)$/)?.[1];
  return { ...rest, slides: content && id ? [{ ...content, id }] : [], slideSeconds: DEFAULT_SLIDE_SECONDS };
}

export const signageScreenSchema = z.preprocess(
  upgradeStoredScreen,
  z.object({
    id: z.string().uuid(),
    name: z.string().min(1).max(MAX_SCREEN_NAME_CHARS),
    code: z.string().regex(SCREEN_CODE_PATTERN),
    venueId: venueIdSchema.optional(),
    rotation: screenRotationSchema,
    slides: z.array(screenSlideSchema).max(MAX_SLIDES_PER_SCREEN),
    slideSeconds: slideSecondsSchema,
    createdAt: z.string().max(40),
    updatedAt: z.string().max(40)
  })
);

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
  slideSeconds: slideSecondsSchema.optional(),
  /** Take every slide off (the screen shows its name and "waiting"). */
  clearSlides: z.literal(true).optional(),
  /** Take these slides off. */
  removeSlideIds: z.array(slideIdSchema).max(MAX_SLIDES_PER_SCREEN).optional(),
  /**
   * Put the slides in this order. Slides it doesn't list (say, one added from another tab since the
   * list was loaded) keep their place after the listed ones rather than being dropped.
   */
  slideOrder: z.array(slideIdSchema).max(MAX_SLIDES_PER_SCREEN).optional(),
  /** Give the screen a new link; the old one stops working straight away. */
  newCode: z.literal(true).optional()
});

/** The form fields that come with an uploaded picture. */
export const publishScreenFieldsSchema = z.object({
  screenIds: z.array(z.string().uuid()).min(1, "Choose at least one screen.").max(MAX_SCREENS),
  /** `add`: a new last slide. `replace`: the only slide, instead of whatever was showing. */
  mode: z.enum(["add", "replace"]).default("replace"),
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
