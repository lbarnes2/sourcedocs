/**
 * Screen link codes and image keys. Safe to import anywhere, browser included.
 *
 * A code is 12 characters from an alphabet without look-alikes (no 0/o, 1/i/l), shown in groups of
 * four: `k7m2-x9pq-4trw`. That's about 59 bits, far too many to guess, yet short enough to type with
 * a TV remote. Codes are matched without regard to case or dashes, so `K7M2X9PQ4TRW` works too.
 */

const ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const GROUPS = 3;
const GROUP_LEN = 4;

export const SCREEN_CODE_PATTERN = /^[2-9a-hjkmnp-z]{4}-[2-9a-hjkmnp-z]{4}-[2-9a-hjkmnp-z]{4}$/;

export function generateScreenCode(): string {
  const chars: string[] = [];
  const limit = 256 - (256 % ALPHABET.length); // reject the tail so every character is equally likely
  while (chars.length < GROUPS * GROUP_LEN) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    for (const b of bytes) {
      if (b < limit && chars.length < GROUPS * GROUP_LEN) chars.push(ALPHABET[b % ALPHABET.length]);
    }
  }
  return formatScreenCode(chars.join(""));
}

function formatScreenCode(raw: string): string {
  const groups: string[] = [];
  for (let i = 0; i < raw.length; i += GROUP_LEN) groups.push(raw.slice(i, i + GROUP_LEN));
  return groups.join("-");
}

/** The canonical form of a typed or linked code, or null when it can't be one. */
export function normalizeScreenCode(input: string): string | null {
  const raw = input.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (raw.length !== GROUPS * GROUP_LEN) return null;
  const code = formatScreenCode(raw);
  return SCREEN_CODE_PATTERN.test(code) ? code : null;
}

export function screenPath(code: string): string {
  return `/screen/${code}`;
}

export const SCREEN_IMAGE_PREFIX = "screen-images/";
export const SCREEN_IMAGE_KEY_PATTERN = /^screen-images\/[a-f0-9-]{36}\.(png|jpg)$/;

/** The file part of an image key (what goes in a URL). */
export function screenImageFile(key: string): string {
  return key.slice(SCREEN_IMAGE_PREFIX.length);
}

/**
 * Which slide is up at a moment in time. Slides change on the clock rather than from when a page
 * loaded, so every TV showing the same slides changes at the same moment.
 */
export function slideIndexAt(now: number, count: number, slideMs: number): number {
  if (count <= 1) return 0;
  return Math.floor(now / slideMs) % count;
}

/** How often the TV page checks for a new picture. */
export const SCREEN_POLL_MS = 30_000;
/** How often the TV page reports that it's on (the management page shows it as online). */
export const SCREEN_HEARTBEAT_MS = 2 * 60_000;
/** A screen counts as online when it checked in within this long. */
export const SCREEN_ONLINE_WINDOW_MS = SCREEN_HEARTBEAT_MS + 90_000;

/**
 * Largest picture the server accepts. Serverless hosts cap request bodies around 4.5 MB, so the
 * browser shrinks anything bigger before uploading.
 */
export const MAX_SCREEN_IMAGE_BYTES = 4 * 1024 * 1024;
