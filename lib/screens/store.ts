/**
 * Digital signage screens: one team-wide list, in R2 at `signage/screens.json` when it's set up,
 * otherwise in `data/signage-screens.json`. Pictures live beside it under `screen-images/`, and each
 * screen's last check-in is a small object of its own so TVs checking in never rewrite the list.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { sniffRasterFormat } from "@/lib/pdf/imageFormat";
import {
  MAX_SCREEN_IMAGE_BYTES,
  SCREEN_IMAGE_KEY_PATTERN,
  SCREEN_IMAGE_PREFIX,
  generateScreenCode,
  screenImageFile
} from "@/lib/screens/code";
import { withKeyLock } from "@/lib/storage/keyedLock";
import {
  isR2Configured,
  r2DeleteObject,
  r2GetManyUtf8,
  r2GetObjectBytes,
  r2GetObjectUtf8,
  r2PutObjectBytes,
  r2PutObjectUtf8
} from "@/lib/storage/r2";
import {
  DEFAULT_SLIDE_SECONDS,
  MAX_SCREENS,
  MAX_SLIDES_PER_SCREEN,
  signageScreenListSchema
} from "@/lib/validation/screenSchemas";
import type { ScreenSlide, SignageScreen, SignageScreenWithStatus } from "@/types";

const LIST_KEY = "signage/screens.json";
const LIST_PATH = path.join(process.cwd(), "data", "signage-screens.json");
const IMAGE_DIR = path.join(process.cwd(), "data", "screen-images");
const SEEN_PREFIX = "signage/screen-seen/";
const SEEN_DIR = path.join(process.cwd(), "data", "screen-seen");

/* ------------------------------------------------------------------------------------------------ */
/* The list                                                                                          */
/* ------------------------------------------------------------------------------------------------ */

export async function listScreens(): Promise<SignageScreen[]> {
  let raw: string | null;
  if (isR2Configured()) raw = await r2GetObjectUtf8(LIST_KEY);
  else raw = await fs.readFile(LIST_PATH, "utf8").catch(() => null);
  if (!raw) return [];
  const parsed = signageScreenListSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error("The saved screen list is damaged.");
  return parsed.data as SignageScreen[];
}

async function writeScreens(screens: SignageScreen[]): Promise<void> {
  const body = JSON.stringify(screens, null, 2);
  if (isR2Configured()) return r2PutObjectUtf8(LIST_KEY, body);
  await fs.mkdir(path.dirname(LIST_PATH), { recursive: true });
  await fs.writeFile(LIST_PATH, body, "utf8");
}

/**
 * Read, change and save the list as one step. Pictures no screen shows any more are deleted
 * afterwards (best effort: a leftover picture is only wasted space).
 */
async function changeScreens<T>(change: (screens: SignageScreen[]) => { screens: SignageScreen[]; result: T }): Promise<T> {
  return withKeyLock(LIST_KEY, async () => {
    const before = await listScreens();
    const { screens, result } = change(structuredClone(before));
    await writeScreens(screens);
    const keysOf = (list: SignageScreen[]) => list.flatMap((s) => s.slides.map((slide) => slide.imageKey));
    const inUse = new Set(keysOf(screens));
    const dropped = new Set(keysOf(before).filter((k) => !inUse.has(k)));
    for (const key of dropped) {
      await deleteScreenImage(key).catch((error) => console.warn("Screens: couldn't delete a picture", error));
    }
    return result;
  });
}

function now(): string {
  return new Date().toISOString();
}

function uniqueCode(screens: SignageScreen[]): string {
  const taken = new Set(screens.map((s) => s.code));
  let code = generateScreenCode();
  while (taken.has(code)) code = generateScreenCode();
  return code;
}

export async function getScreenByCode(code: string): Promise<SignageScreen | null> {
  return (await listScreens()).find((s) => s.code === code) ?? null;
}

export async function createScreen(input: Pick<SignageScreen, "name" | "rotation"> & { venueId?: string | null }): Promise<SignageScreen> {
  return changeScreens((screens) => {
    if (screens.length >= MAX_SCREENS) throw new Error(`You can have at most ${MAX_SCREENS} screens.`);
    const stamp = now();
    const screen: SignageScreen = {
      id: crypto.randomUUID(),
      name: input.name,
      code: uniqueCode(screens),
      ...(input.venueId ? { venueId: input.venueId } : {}),
      rotation: input.rotation,
      slides: [],
      slideSeconds: DEFAULT_SLIDE_SECONDS,
      createdAt: stamp,
      updatedAt: stamp
    };
    return { screens: [...screens, screen], result: screen };
  });
}

export type ScreenUpdate = {
  name?: string;
  venueId?: string | null;
  rotation?: SignageScreen["rotation"];
  slideSeconds?: number;
  clearSlides?: true;
  removeSlideIds?: string[];
  slideOrder?: string[];
  newCode?: true;
};

/** The slides after an update: cleared, thinned out, then put in the order asked for. */
function updatedSlides(slides: ScreenSlide[], update: ScreenUpdate): ScreenSlide[] {
  if (update.clearSlides) return [];
  const removed = new Set(update.removeSlideIds ?? []);
  let next = slides.filter((slide) => !removed.has(slide.id));
  if (update.slideOrder) {
    const rank = new Map(update.slideOrder.map((id, i) => [id, i]));
    // Unlisted slides go after the listed ones, in their current order (stable sort).
    next = [...next].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
  }
  return next;
}

/** Change a screen's details; null when there's no such screen. */
export async function updateScreen(id: string, update: ScreenUpdate): Promise<SignageScreen | null> {
  return changeScreens((screens) => {
    const index = screens.findIndex((s) => s.id === id);
    if (index < 0) return { screens, result: null };
    const old = screens[index];
    const next: SignageScreen = {
      ...old,
      ...(update.name !== undefined ? { name: update.name } : {}),
      ...(update.rotation !== undefined ? { rotation: update.rotation } : {}),
      ...(update.slideSeconds !== undefined ? { slideSeconds: update.slideSeconds } : {}),
      slides: updatedSlides(old.slides, update),
      ...(update.newCode ? { code: uniqueCode(screens) } : {}),
      updatedAt: now()
    };
    if (update.venueId !== undefined) {
      if (update.venueId) next.venueId = update.venueId;
      else delete next.venueId;
    }
    screens[index] = next;
    return { screens, result: next };
  });
}

export async function deleteScreen(id: string): Promise<boolean> {
  const removed = await changeScreens((screens) => {
    const kept = screens.filter((s) => s.id !== id);
    return { screens: kept, result: kept.length !== screens.length };
  });
  if (removed) await clearHeartbeat(id).catch(() => undefined);
  return removed;
}

/**
 * Put one picture on several screens: as an extra slide at the end (`add`), or as the only slide
 * (`replace`). The picture is stored once and shared; if none of the screens exist any more it's
 * deleted again. Returns the screens that now show it.
 */
export async function publishToScreens(
  screenIds: string[],
  bytes: Buffer,
  details: Pick<ScreenSlide, "title" | "width" | "height">,
  mode: "add" | "replace"
): Promise<SignageScreen[]> {
  const imageKey = await saveScreenImage(bytes);
  try {
    const updated = await changeScreens((screens) => {
      const wanted = new Set(screenIds);
      const publishedAt = now();
      const full = screens.filter((s) => wanted.has(s.id) && mode === "add" && s.slides.length >= MAX_SLIDES_PER_SCREEN);
      if (full.length) {
        throw new Error(
          `${full.map((s) => s.name).join(", ")} already ${full.length === 1 ? "has" : "have"} ${MAX_SLIDES_PER_SCREEN} slides. Remove some first.`
        );
      }
      const changed: SignageScreen[] = [];
      const next = screens.map((s) => {
        if (!wanted.has(s.id)) return s;
        // Each screen gets its own slide id, so removing it from one screen leaves the others alone.
        const slide: ScreenSlide = { id: crypto.randomUUID(), imageKey, ...details, publishedAt };
        const screen = { ...s, slides: mode === "add" ? [...s.slides, slide] : [slide], updatedAt: publishedAt };
        changed.push(screen);
        return screen;
      });
      return { screens: next, result: changed };
    });
    if (!updated.length) throw new Error("Those screens no longer exist.");
    return updated;
  } catch (error) {
    // Only if nothing kept it: a failed check runs before anything is saved.
    const stillUsed = (await listScreens().catch(() => [])).some((s) => s.slides.some((slide) => slide.imageKey === imageKey));
    if (!stillUsed) await deleteScreenImage(imageKey).catch(() => undefined);
    throw error;
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* Pictures                                                                                          */
/* ------------------------------------------------------------------------------------------------ */

function imagePathFor(key: string): string {
  if (!SCREEN_IMAGE_KEY_PATTERN.test(key)) throw new Error("Invalid picture key.");
  return path.join(IMAGE_DIR, screenImageFile(key));
}

async function saveScreenImage(bytes: Buffer): Promise<string> {
  if (bytes.length > MAX_SCREEN_IMAGE_BYTES) {
    throw new Error(`Pictures for screens must be at most ${MAX_SCREEN_IMAGE_BYTES / (1024 * 1024)} MB.`);
  }
  const format = sniffRasterFormat(new Uint8Array(bytes));
  if (!format) throw new Error("Pictures for screens must be PNG or JPEG.");
  const key = `${SCREEN_IMAGE_PREFIX}${crypto.randomUUID()}.${format === "png" ? "png" : "jpg"}`;
  if (isR2Configured()) {
    await r2PutObjectBytes(key, bytes, format === "png" ? "image/png" : "image/jpeg");
  } else {
    await fs.mkdir(IMAGE_DIR, { recursive: true });
    await fs.writeFile(imagePathFor(key), bytes);
  }
  return key;
}

/** A picture's bytes, or null when it's gone. */
export async function getScreenImage(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const file = imagePathFor(key);
  const contentType = key.endsWith(".png") ? "image/png" : "image/jpeg";
  if (isR2Configured()) {
    const got = await r2GetObjectBytes(key);
    return got ? { bytes: new Uint8Array(got.body), contentType } : null;
  }
  try {
    return { bytes: new Uint8Array(await fs.readFile(file)), contentType };
  } catch {
    return null;
  }
}

async function deleteScreenImage(key: string): Promise<void> {
  const file = imagePathFor(key);
  if (isR2Configured()) await r2DeleteObject(key);
  else await fs.rm(file, { force: true });
}

/* ------------------------------------------------------------------------------------------------ */
/* Check-ins                                                                                         */
/* ------------------------------------------------------------------------------------------------ */

function seenPathFor(id: string): string {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid screen id.");
  return path.join(SEEN_DIR, `${id}.txt`);
}

/** Note that a screen's TV just checked in. */
export async function recordHeartbeat(id: string): Promise<void> {
  const file = seenPathFor(id);
  const stamp = now();
  if (isR2Configured()) return r2PutObjectUtf8(`${SEEN_PREFIX}${id}`, stamp);
  await fs.mkdir(SEEN_DIR, { recursive: true });
  await fs.writeFile(file, stamp, "utf8");
}

async function clearHeartbeat(id: string): Promise<void> {
  const file = seenPathFor(id);
  if (isR2Configured()) await r2DeleteObject(`${SEEN_PREFIX}${id}`);
  else await fs.rm(file, { force: true });
}

function validStamp(raw: string | null): string | null {
  const t = raw?.trim();
  return t && !Number.isNaN(Date.parse(t)) ? t : null;
}

/** Every screen with when its TV last checked in. */
export async function listScreensWithStatus(): Promise<SignageScreenWithStatus[]> {
  const screens = await listScreens();
  let seen: Array<string | null>;
  if (isR2Configured()) {
    const got = await r2GetManyUtf8(screens.map((s) => `${SEEN_PREFIX}${s.id}`));
    seen = got.map((g) => validStamp(g.raw));
  } else {
    seen = await Promise.all(
      screens.map((s) =>
        fs
          .readFile(seenPathFor(s.id), "utf8")
          .then(validStamp)
          .catch(() => null)
      )
    );
  }
  return screens.map((s, i) => ({ ...s, lastSeenAt: seen[i] }));
}
