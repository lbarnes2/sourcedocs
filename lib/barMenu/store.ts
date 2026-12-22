import type { SavedBy } from "@/types/auth";
import { promises as fs } from "node:fs";
import path from "node:path";
import { emptyBarBank } from "@/lib/barMenu/menu";
import { withKeyLock } from "@/lib/storage/keyedLock";
import { isR2Configured, r2DeleteObject, r2GetObjectUtf8, r2ListObjectKeys, r2PutObjectUtf8 } from "@/lib/storage/r2";
import { barMenuSavedFileSchema, barProductBankSchema } from "@/lib/validation/barMenuSchemas";
import type { BarMenuSavedFile, BarProductBank } from "@/types/barMenu";

/**
 * The product bank and saved bar menus live in R2 when it is configured, otherwise on this server under
 * `data/` (the same fallback the other tools use).
 */
const BANK_KEY = "bar-menu/product-bank.json";
const BANK_FS_PATH = path.join(process.cwd(), "data", "bar-menu", "product-bank.json");
export const BAR_MENU_PREFIX = "bar-menus/";
const MENUS_FS_DIR = path.join(process.cwd(), "data", "bar-menus");
const SAFE_NAME = /^[A-Za-z0-9_-]{1,200}\.json$/;

async function readText(key: string, fsPath: string): Promise<string | null> {
  if (isR2Configured()) return r2GetObjectUtf8(key);
  try {
    return await fs.readFile(fsPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writeText(key: string, fsPath: string, body: string): Promise<void> {
  if (isR2Configured()) return r2PutObjectUtf8(key, body);
  await fs.mkdir(path.dirname(fsPath), { recursive: true });
  await fs.writeFile(fsPath, body, "utf8");
}

export async function getBarProductBank(): Promise<BarProductBank> {
  const raw = await readText(BANK_KEY, BANK_FS_PATH);
  if (!raw) return emptyBarBank();
  const parsed = barProductBankSchema.safeParse(JSON.parse(raw) as unknown);
  if (!parsed.success) throw new Error("The stored product bank could not be read.");
  return parsed.data;
}

export class StaleBankError extends Error {
  constructor(public readonly current: BarProductBank) {
    super("The product bank was changed elsewhere since you opened it.");
  }
}

/** Saves the bank unless someone else saved since `baseRevision`; returns the stored copy. */
export function saveBarProductBank(
  baseRevision: number,
  contents: Pick<BarProductBank, "tiers" | "categories" | "products">
): Promise<BarProductBank> {
  return withKeyLock(BANK_KEY, async () => {
    const current = await getBarProductBank();
    if (current.revision !== baseRevision) throw new StaleBankError(current);
    const next: BarProductBank = { ...contents, revision: current.revision + 1, updatedAt: new Date().toISOString() };
    await writeText(BANK_KEY, BANK_FS_PATH, JSON.stringify(next));
    return next;
  });
}

function menuKey(id: string): { key: string; fsPath: string } {
  const name = `${id}.json`;
  if (!SAFE_NAME.test(name)) throw new Error("Invalid bar menu id.");
  return { key: `${BAR_MENU_PREFIX}${name}`, fsPath: path.join(MENUS_FS_DIR, name) };
}

export function safeBarMenuId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 200) || "menu";
}

export type BarMenuListItem = { id: string; name: string; savedAt: string; savedBy?: SavedBy; tierName: string };

async function listMenuIds(): Promise<string[]> {
  let names: string[];
  if (isR2Configured()) {
    names = (await r2ListObjectKeys(BAR_MENU_PREFIX)).map((key) => key.slice(BAR_MENU_PREFIX.length));
  } else {
    names = await fs.readdir(MENUS_FS_DIR).catch(() => [] as string[]);
  }
  return names.filter((n) => SAFE_NAME.test(n)).map((n) => n.slice(0, -".json".length));
}

export async function getSavedBarMenu(id: string): Promise<BarMenuSavedFile | null> {
  const { key, fsPath } = menuKey(id);
  const raw = await readText(key, fsPath);
  if (!raw) return null;
  const parsed = barMenuSavedFileSchema.safeParse(JSON.parse(raw) as unknown);
  return parsed.success ? parsed.data : null;
}

export async function listSavedBarMenus(): Promise<BarMenuListItem[]> {
  const ids = await listMenuIds();
  const loaded = await Promise.all(
    ids.map(async (id) => {
      try {
        const doc = await getSavedBarMenu(id);
        return doc ? ({ id, name: doc.name, savedAt: doc.savedAt, savedBy: doc.savedBy, tierName: doc.tierName } as BarMenuListItem) : null;
      } catch {
        return null;
      }
    })
  );
  return loaded.filter((m): m is BarMenuListItem => m !== null).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export async function putSavedBarMenu(id: string, doc: BarMenuSavedFile): Promise<void> {
  const { key, fsPath } = menuKey(id);
  await writeText(key, fsPath, JSON.stringify(doc));
}

export async function deleteSavedBarMenu(id: string): Promise<void> {
  const { key, fsPath } = menuKey(id);
  if (isR2Configured()) return r2DeleteObject(key);
  await fs.rm(fsPath, { force: true });
}
