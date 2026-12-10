import { screenImageFile } from "@/lib/screens/code";
import type { LiveScreenState, SignageScreen } from "@/types";

/** What a screen's TV needs to know (no ids, venues or other screens). */
export function liveStateOf(screen: SignageScreen): LiveScreenState {
  const key = screen.content?.imageKey ?? null;
  return {
    name: screen.name,
    version: [key ?? "none", screen.rotation, screen.name].join("|"),
    rotation: screen.rotation,
    imageUrl: key ? `/api/live/${screen.code}/image/${screenImageFile(key)}` : null
  };
}

/** Headers for every public screen response: never cached, never indexed, no referrer. */
export const LIVE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer"
} as const;
