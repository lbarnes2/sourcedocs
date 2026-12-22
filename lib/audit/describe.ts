/**
 * Which requests go in the activity log, and how each reads in plain English.
 * Every change (anything but GET) is logged. Reads are logged only where they open personal data.
 */

import type { ActivityEntry } from "@/lib/audit/activity";

type Rule = { pattern: RegExp; method: string; action: string };

/** First match wins. `*` matches any method. */
const RULES: Rule[] = [
  { pattern: /^\/api\/auth\/password$/, method: "POST", action: "Changed their password" },
  { pattern: /^\/api\/auth\/sessions$/, method: "DELETE", action: "Signed out of other devices" },

  { pattern: /^\/api\/users$/, method: "POST", action: "Added an account" },
  { pattern: /^\/api\/users\/[^/]+$/, method: "PATCH", action: "Changed an account" },
  { pattern: /^\/api\/users\/[^/]+$/, method: "DELETE", action: "Deleted an account" },

  { pattern: /^\/api\/events$/, method: "POST", action: "Created an event" },
  { pattern: /^\/api\/events\/[^/]+$/, method: "PATCH", action: "Changed an event" },
  { pattern: /^\/api\/events\/[^/]+$/, method: "DELETE", action: "Deleted an event" },
  { pattern: /^\/api\/events\/[^/]+\/links$/, method: "POST", action: "Added a document to an event" },
  { pattern: /^\/api\/events\/[^/]+\/links$/, method: "DELETE", action: "Removed a document from an event" },

  { pattern: /^\/api\/events\/[^/]+\/function-sheet$/, method: "GET", action: "Printed a function sheet (guest list)" },
  { pattern: /^\/api\/projects\/[^/]+$/, method: "GET", action: "Opened a banqueting project (guest list)" },
  { pattern: /^\/api\/projects$/, method: "POST", action: "Saved a banqueting project" },
  { pattern: /^\/api\/projects\/[^/]+$/, method: "DELETE", action: "Deleted a banqueting project" },
  { pattern: /^\/api\/generate$/, method: "POST", action: "Printed banqueting documents (guest list)" },

  { pattern: /^\/api\/buffet-menu\/saved$/, method: "PUT", action: "Saved a buffet menu" },
  { pattern: /^\/api\/buffet-menu\/saved\/[^/]+$/, method: "DELETE", action: "Deleted a buffet menu" },
  { pattern: /^\/api\/buffet-menu\/settings$/, method: "PUT", action: "Changed buffet settings" },
  { pattern: /^\/api\/buffet-menu\/generate$/, method: "POST", action: "Printed a buffet menu" },

  { pattern: /^\/api\/bar-menu\/bank$/, method: "PUT", action: "Changed the bar product bank" },
  { pattern: /^\/api\/bar-menu\/saved$/, method: "PUT", action: "Saved a bar menu" },
  { pattern: /^\/api\/bar-menu\/saved\/[^/]+$/, method: "DELETE", action: "Deleted a bar menu" },
  { pattern: /^\/api\/bar-menu\/generate$/, method: "POST", action: "Printed a bar menu" },

  { pattern: /^\/api\/floorplans\/saved$/, method: "PUT", action: "Saved a floorplan" },
  { pattern: /^\/api\/floorplans\/saved\/[^/]+$/, method: "DELETE", action: "Deleted a floorplan" },
  { pattern: /^\/api\/floorplans\/generate$/, method: "POST", action: "Printed a floorplan" },
  { pattern: /^\/api\/floorplans\/trace$/, method: "POST", action: "Uploaded a plan to trace" },
  { pattern: /^\/api\/floorplans\/venues\/[^/]+\/(rooms|map|combine|mazemap-import)$/, method: "*", action: "Changed a venue's rooms or map" },

  { pattern: /^\/api\/venues$/, method: "POST", action: "Added a venue" },
  { pattern: /^\/api\/venues\/[^/]+$/, method: "PATCH", action: "Changed a venue" },
  { pattern: /^\/api\/venues\/[^/]+$/, method: "DELETE", action: "Deleted a venue" },
  { pattern: /^\/api\/venues\/[^/]+\/(rooms\/)?merge$/, method: "POST", action: "Merged venues or rooms" },
  { pattern: /^\/api\/venues\/[^/]+\/summary$/, method: "POST", action: "Printed a venue summary" },
  { pattern: /^\/api\/venue-photos$/, method: "POST", action: "Uploaded a venue photo" },

  { pattern: /^\/api\/screens$/, method: "POST", action: "Added a screen" },
  { pattern: /^\/api\/screens\/[^/]+$/, method: "PATCH", action: "Changed a screen" },
  { pattern: /^\/api\/screens\/[^/]+$/, method: "DELETE", action: "Deleted a screen" },
  { pattern: /^\/api\/screens\/publish$/, method: "POST", action: "Sent a sign to screens" },

  { pattern: /^\/api\/signage\/generate$/, method: "POST", action: "Printed signs" },
  { pattern: /^\/api\/signage\/general$/, method: "POST", action: "Printed a general sign" },
  { pattern: /^\/api\/signage\/general\/templates$/, method: "*", action: "Changed sign templates" },
  { pattern: /^\/api\/signage\/venues\/[^/]+$/, method: "PUT", action: "Saved a venue sign pack" },
  { pattern: /^\/api\/signage\/venues\/[^/]+$/, method: "DELETE", action: "Deleted a venue sign pack" },

  { pattern: /^\/api\/logos\/(client|venue)$/, method: "POST", action: "Uploaded a logo" },
  { pattern: /^\/api\/logos\/(client|venue)$/, method: "PATCH", action: "Changed a logo" },
  { pattern: /^\/api\/logos\/(client|venue)$/, method: "DELETE", action: "Deleted a logo" },
  { pattern: /^\/api\/profiles$/, method: "POST", action: "Saved a profile" },
  { pattern: /^\/api\/profiles$/, method: "DELETE", action: "Deleted a profile" },

  { pattern: /^\/api\/settings$/, method: "PATCH", action: "Changed Settings" },
  { pattern: /^\/api\/settings\/backgrounds$/, method: "POST", action: "Uploaded a poster background" },
  { pattern: /^\/api\/settings\/backgrounds$/, method: "DELETE", action: "Deleted a poster background" },
  { pattern: /^\/api\/mazemap\/connect$/, method: "POST", action: "Checked a MazeMap link" }
];

/**
 * PDF previews re-render as people type, so prints are logged at most once per person, path and
 * PRINT_REPEAT_MS on each server instance. A half-typed sign that can't be drawn yet isn't a print.
 */
const PRINT_PATHS = /\/generate$|^\/api\/signage\/general$|\/summary$/;
const PRINT_REPEAT_MS = 10 * 60_000;
const lastPrint = new Map<string, number>();

/** The log line for this request, or null when it isn't logged. */
export function describeRequest(
  method: string,
  pathname: string,
  userId: string,
  outcome: ActivityEntry["outcome"]
): string | null {
  const m = method.toUpperCase();
  if (m === "HEAD" || m === "OPTIONS") return null;
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (!path.startsWith("/api/")) return null;
  const rule = RULES.find((r) => (r.method === "*" || r.method === m) && r.pattern.test(path));
  if (m === "GET") return rule && rule.method === "GET" ? rule.action : null;

  if (m === "POST" && PRINT_PATHS.test(path)) {
    if (outcome === "failed") return null;
    const key = `${userId} ${path}`;
    const now = Date.now();
    if ((lastPrint.get(key) ?? 0) > now - PRINT_REPEAT_MS) return null;
    lastPrint.set(key, now);
    if (lastPrint.size > 5000) lastPrint.clear();
  }
  return rule?.action ?? `${m} ${path}`;
}
