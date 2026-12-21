"use client";

import localFont from "next/font/local";
import { memo, useCallback, useEffect, useState } from "react";
import { type MeasureText, annotationShapes } from "@/lib/venues/annotations";
import type { PhotoAnnotation, VenuePhoto } from "@/types";

/** The font labels print in, so they're the same width here as on the venue summary. */
const labelFont = localFont({ src: "../../lib/fonts/OpenSans-Bold.ttf", weight: "700", display: "swap", preload: false });
const LABEL_FAMILY = labelFont.style.fontFamily;

let canvas: CanvasRenderingContext2D | null = null;

/** Measures label text. Changes once the font has loaded, so whatever used it draws again. */
export function useMeasureText(): MeasureText {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    document.fonts
      .load(`700 100px ${LABEL_FAMILY}`)
      .then(() => !cancelled && setLoaded(true))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return useCallback(
    (text, size) => {
      canvas ??= document.createElement("canvas").getContext("2d");
      if (!canvas) return text.length * size * 0.6;
      canvas.font = `700 100px ${LABEL_FAMILY}`;
      return (canvas.measureText(text).width * size) / 100;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new function once the font is there
    [loaded]
  );
}

/** One mark, as SVG in the photo's pixels. */
export const AnnotationMark = memo(function AnnotationMark({
  annotation,
  width,
  height,
  measure
}: {
  annotation: PhotoAnnotation;
  width: number;
  height: number;
  measure: MeasureText;
}) {
  return (
    <g>
      {annotationShapes(annotation, { width, height }, measure).map((s, i) =>
        s.kind === "text" ? (
          <text key={i} x={s.x} y={s.y} fontSize={s.size} fill={s.fill} fontFamily={LABEL_FAMILY} fontWeight={700} style={{ whiteSpace: "pre" }}>
            {s.text}
          </text>
        ) : (
          <path
            key={i}
            d={s.d}
            fill={s.fill ?? "none"}
            stroke={s.stroke}
            strokeWidth={s.strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            transform={s.at ? `translate(${s.at.x} ${s.at.y}) scale(${s.at.scale})` : undefined}
          />
        )
      )}
    </g>
  );
});

/** A photo's marks over its thumbnail, cropped to fill it just as the image is. */
export function AnnotationOverlay({ photo }: { photo: VenuePhoto }) {
  const measure = useMeasureText();
  if (!photo.annotations?.length) return null;
  return (
    <svg className="venue-photo-marks" viewBox={`0 0 ${photo.width} ${photo.height}`} preserveAspectRatio="xMidYMid slice" aria-hidden>
      {photo.annotations.map((a) => (
        <AnnotationMark key={a.id} annotation={a} width={photo.width} height={photo.height} measure={measure} />
      ))}
    </svg>
  );
}
