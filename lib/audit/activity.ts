/**
 * Activity log: who signed in, changed, deleted, printed or opened guest lists, and when. Admins read it
 * under Settings → Activity. One small object per entry (R2 can't append), grouped by organisation and
 * day so a week can be listed without reading everything. Entries older than RETENTION_DAYS are removed.
 *
 * Entries hold the network address, because that's what makes a security log useful; they are kept
 * for RETENTION_DAYS only.
 */
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  isR2Configured,
  r2DeleteObject,
  r2GetManyUtf8,
  r2ListObjectKeys,
  r2PutObjectUtf8
} from "@/lib/storage/r2";

export const RETENTION_DAYS = 90;
const R2_PREFIX = "audit/";
const FS_DIR = path.join(process.cwd(), "data", "audit");
const MAX_LISTED = 1000;

export interface ActivityEntry {
  at: string;
  orgId: string;
  userId: string | null;
  /** Name as it was then, or the email typed for a failed sign-in. */
  who: string;
  /** Plain-English summary, e.g. "Saved an event". */
  action: string;
  method: string;
  path: string;
  address: string;
  /** "denied" when it was refused (e.g. a wrong password); "failed" when it was allowed but didn't work. */
  outcome: "ok" | "denied" | "failed";
}

function day(iso: string): string {
  return iso.slice(0, 10);
}

/** Org ids are ours ("default"), but keep keys tidy whatever they become. */
function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "_";
}

function entryKey(entry: ActivityEntry): string {
  const stamp = entry.at.replace(/[:.]/g, "-");
  return `${safeSegment(entry.orgId)}/${day(entry.at)}/${stamp}-${randomBytes(4).toString("hex")}.json`;
}

/** Never throws: a logging hiccup mustn't stop someone saving their work. */
export async function recordActivity(entry: Omit<ActivityEntry, "at"> & { at?: string }): Promise<void> {
  const full: ActivityEntry = { ...entry, at: entry.at ?? new Date().toISOString() };
  try {
    const key = entryKey(full);
    const body = JSON.stringify(full);
    if (isR2Configured()) {
      await r2PutObjectUtf8(`${R2_PREFIX}${key}`, body);
    } else {
      const file = path.join(FS_DIR, key);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, body, "utf8");
    }
  } catch (error) {
    console.error("Activity log: couldn't record an entry", error);
  }
}

async function listDayKeys(orgId: string): Promise<string[]> {
  const prefix = `${safeSegment(orgId)}/`;
  if (isR2Configured()) {
    return (await r2ListObjectKeys(`${R2_PREFIX}${prefix}`)).map((k) => k.slice(R2_PREFIX.length));
  }
  const root = path.join(FS_DIR, safeSegment(orgId));
  const days = await fs.readdir(root).catch(() => [] as string[]);
  const keys: string[] = [];
  for (const d of days) {
    for (const f of await fs.readdir(path.join(root, d)).catch(() => [] as string[])) keys.push(`${prefix}${d}/${f}`);
  }
  return keys;
}

async function readEntries(keys: string[]): Promise<ActivityEntry[]> {
  const raws = isR2Configured()
    ? (await r2GetManyUtf8(keys.map((k) => `${R2_PREFIX}${k}`))).map((r) => r.raw)
    : await Promise.all(keys.map((k) => fs.readFile(path.join(FS_DIR, k), "utf8").catch(() => null)));
  const entries: ActivityEntry[] = [];
  for (const raw of raws) {
    if (!raw) continue;
    try {
      entries.push(JSON.parse(raw) as ActivityEntry);
    } catch {
      /* skip a damaged entry */
    }
  }
  return entries;
}

async function deleteKeys(keys: string[]): Promise<void> {
  for (const k of keys) {
    if (isR2Configured()) await r2DeleteObject(`${R2_PREFIX}${k}`).catch(() => undefined);
    else await fs.rm(path.join(FS_DIR, k), { force: true }).catch(() => undefined);
  }
}

/**
 * The organisation's activity for the last `days` days, newest first (at most MAX_LISTED entries).
 * Also clears out entries past RETENTION_DAYS.
 */
export async function listActivity(orgId: string, days: number): Promise<{ entries: ActivityEntry[]; truncated: boolean }> {
  const keys = await listDayKeys(orgId);
  const dayOf = (k: string) => k.split("/")[1] ?? "";
  const retentionCutoff = day(new Date(Date.now() - RETENTION_DAYS * 86_400_000).toISOString());
  const expired = keys.filter((k) => dayOf(k) < retentionCutoff);
  if (expired.length) await deleteKeys(expired);

  const cutoff = day(new Date(Date.now() - (days - 1) * 86_400_000).toISOString());
  /* Keys sort by time within a day, and days sort as dates, so sorting the keys sorts the entries. */
  const wanted = keys.filter((k) => dayOf(k) >= cutoff).sort().reverse();
  const entries = await readEntries(wanted.slice(0, MAX_LISTED));
  entries.sort((a, b) => b.at.localeCompare(a.at));
  return { entries, truncated: wanted.length > MAX_LISTED };
}
