import { z } from "zod";
import { MAX_ANNOTATIONS, MAX_LABEL_CHARS, MAX_PEN_POINTS } from "@/lib/venues/annotations";
import { ANNOTATION_SYMBOL_IDS } from "@/lib/venues/annotationSymbols";

/** Photo pixels. A mark can run off the photo (it's cut off at the edge), so negatives are fine. */
const coord = z.number().finite().min(-50_000).max(50_000);
const length = z.number().finite().min(0).max(50_000);
const base = {
  id: z.string().min(1).max(100),
  color: z.string().regex(/^#[0-9a-f]{6}$/i, "Invalid colour.")
};
const thick = z.boolean().optional();
const box = { ...base, x: coord, y: coord, w: length, h: length, thick };
const ends = { ...base, x1: coord, y1: coord, x2: coord, y2: coord, thick };

export const photoAnnotationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ellipse"), ...box }),
  z.object({ type: z.literal("rect"), ...box }),
  z.object({ type: z.literal("line"), ...ends }),
  z.object({ type: z.literal("arrow"), ...ends }),
  z.object({
    type: z.literal("pen"),
    ...base,
    points: z
      .array(coord)
      .min(2)
      .max(MAX_PEN_POINTS * 2)
      .refine((p) => p.length % 2 === 0, "Invalid drawing."),
    thick
  }),
  z.object({ type: z.literal("text"), ...base, x: coord, y: coord, size: length, text: z.string().trim().min(1).max(MAX_LABEL_CHARS) }),
  z.object({ type: z.literal("symbol"), ...base, x: coord, y: coord, size: length, symbol: z.enum(ANNOTATION_SYMBOL_IDS) })
]);

/** Left out altogether when there are none, as the store does, so a saved venue compares equal to the page's. */
export const photoAnnotationsSchema = z
  .array(photoAnnotationSchema)
  .max(MAX_ANNOTATIONS, `At most ${MAX_ANNOTATIONS} annotations on a photo.`)
  .optional()
  .transform((list) => (list?.length ? list : undefined));
