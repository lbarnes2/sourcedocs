import type { PaperOrientation, PaperSize } from "@/types/paper";

/**
 * The clear area of an Empty Belly poster: how far in from each edge the artwork stops, as a percentage of the
 * page's width (left, right) or height (top, bottom). Menus and signs print inside it. Safe for the browser.
 */
export type PosterMargins = { top: number; right: number; bottom: number; left: number };

export type PosterEdge = keyof PosterMargins;
export const POSTER_EDGES: readonly PosterEdge[] = ["top", "right", "bottom", "left"];

/** A4 portrait, the shape posters are made in. */
export const POSTER_W_MM = 210;
export const POSTER_H_MM = 297;

/**
 * The band every poster kept before margins could be set: 18% to 82% of the height, and the 12 mm the
 * display menu has always left each side.
 */
export const DEFAULT_POSTER_MARGINS: PosterMargins = {
  top: 18,
  bottom: 18,
  left: (12 / POSTER_W_MM) * 100,
  right: (12 / POSTER_W_MM) * 100
};

/** The furthest one edge may come in. */
export const MAX_POSTER_MARGIN = 45;
/** The clear area never gets narrower or shorter than this share of the page. */
export const MIN_POSTER_CLEAR = 20;

export function isDefaultPosterMargins(m: PosterMargins): boolean {
  return POSTER_EDGES.every((edge) => Math.abs(m[edge] - DEFAULT_POSTER_MARGINS[edge]) < 0.01);
}

/** Each edge kept between 0 and the maximum, and opposite edges kept far enough apart. */
export function clampPosterMargins(m: PosterMargins): PosterMargins {
  const one = (v: number) => (Number.isFinite(v) ? Math.min(MAX_POSTER_MARGIN, Math.max(0, v)) : 0);
  const out = { top: one(m.top), right: one(m.right), bottom: one(m.bottom), left: one(m.left) };
  const room = 100 - MIN_POSTER_CLEAR;
  if (out.top + out.bottom > room) out.bottom = Math.max(0, room - out.top);
  if (out.left + out.right > room) out.right = Math.max(0, room - out.left);
  return out;
}

/** The poster's own margins, or the default ones. */
export function posterMarginsFor(byKey: Record<string, PosterMargins> | undefined, key: string): PosterMargins {
  return byKey?.[key] ?? DEFAULT_POSTER_MARGINS;
}

/** The clear area on a page of the given size, in PDF units (origin bottom-left). */
export function posterClearBox(
  m: PosterMargins,
  pageW: number,
  pageH: number
): { x: number; y: number; width: number; height: number } {
  const x = (m.left / 100) * pageW;
  const y = (m.bottom / 100) * pageH;
  return { x, y, width: pageW - x - (m.right / 100) * pageW, height: pageH - y - (m.top / 100) * pageH };
}

/** A margin as millimetres on an A4 poster, for showing to people. */
export function posterMarginMm(m: PosterMargins, edge: PosterEdge): number {
  const span = edge === "left" || edge === "right" ? POSTER_W_MM : POSTER_H_MM;
  return (m[edge] / 100) * span;
}

export function posterMarginFromMm(edge: PosterEdge, mm: number): number {
  const span = edge === "left" || edge === "right" ? POSTER_W_MM : POSTER_H_MM;
  return (mm / span) * 100;
}

/**
 * What a sign is printed on: `SIGN_BACKGROUND_BORDER` for the coloured border, a poster key, or blank for the
 * default chosen on the Settings page.
 */
export const SIGN_BACKGROUND_BORDER = "border";

/** Posters are A4 portrait, so they print on portrait A4 and A3 signs; other signs keep the coloured border. */
export function posterFitsSign(paperSize: PaperSize, orientation: PaperOrientation): boolean {
  return orientation === "portrait" && (paperSize === "A4" || paperSize === "A3");
}
