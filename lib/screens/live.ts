import { screenImageFile } from "@/lib/screens/code";
import type { LiveScreenState, SignageScreen } from "@/types";

/**
 * Which deployment is answering. On Vercel it changes with every deploy, so TVs reload and pick up
 * the new version of their page; elsewhere it stays put (a TV then picks it up at its twice-daily reload).
 */
export const LIVE_BUILD = process.env.VERCEL_DEPLOYMENT_ID ?? process.env.VERCEL_GIT_COMMIT_SHA ?? "local";

/** What a screen's TV needs to know (no ids, venues or other screens). */
export function liveStateOf(screen: SignageScreen): LiveScreenState {
  const slides = screen.slides.map((slide) => `/api/live/${screen.code}/image/${screenImageFile(slide.imageKey)}`);
  return {
    name: screen.name,
    version: [screen.slides.map((s) => s.imageKey).join(","), screen.slideSeconds, screen.rotation, screen.name].join("|"),
    rotation: screen.rotation,
    slides,
    slideSeconds: screen.slideSeconds,
    imageUrl: slides[0] ?? null,
    build: LIVE_BUILD
  };
}

/** Headers for every public screen response: never cached, never indexed, no referrer. */
export const LIVE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer"
} as const;
