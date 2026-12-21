import { LineCapStyle, LineJoinStyle, clip, endPath, popGraphicsState, pushGraphicsState, rectangle, setLineJoin, type PDFFont, type PDFPage } from "pdf-lib";
import { hexToRgb } from "@/lib/pdf/color";
import { dropUndrawableEmoji, fitTextToFont } from "@/lib/pdf/fontText";
import { annotationShapes } from "@/lib/venues/annotations";
import type { VenuePhoto } from "@/types";

/** Draw a photo's annotations over it, where it was printed at `x`, `top` (its top edge), cut off at its edges. */
export function drawPhotoAnnotations(page: PDFPage, photo: VenuePhoto, box: { x: number; top: number; w: number; h: number }, font: PDFFont): void {
  if (!photo.annotations?.length) return;
  const k = box.w / photo.width;
  const measure = (text: string, size: number) => font.widthOfTextAtSize(text, size);
  const color = (hex: string) => hexToRgb(hex, "#111111");

  page.pushOperators(pushGraphicsState(), rectangle(box.x, box.top - box.h, box.w, box.h), clip(), endPath(), setLineJoin(LineJoinStyle.Round));
  for (const raw of photo.annotations) {
    const a = raw.type === "text" ? { ...raw, text: fitTextToFont(dropUndrawableEmoji(raw.text, [font]), font) } : raw;
    if (a.type === "text" && !a.text) continue;
    for (const shape of annotationShapes(a, photo, measure)) {
      if (shape.kind === "text") {
        page.drawText(shape.text, { x: box.x + shape.x * k, y: box.top - shape.y * k, size: shape.size * k, font, color: color(shape.fill) });
        continue;
      }
      // Stroke widths are in the path's own units: pdf-lib scales them with the path.
      page.drawSvgPath(shape.d, {
        x: box.x + (shape.at?.x ?? 0) * k,
        y: box.top - (shape.at?.y ?? 0) * k,
        scale: k * (shape.at?.scale ?? 1),
        ...(shape.fill ? { color: color(shape.fill) } : {}),
        ...(shape.stroke ? { borderColor: color(shape.stroke), borderWidth: shape.strokeWidth ?? 1, borderLineCap: LineCapStyle.Round } : {})
      });
    }
  }
  page.pushOperators(popGraphicsState());
}
