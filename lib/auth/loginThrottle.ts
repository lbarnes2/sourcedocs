/**
 * Limits on password guessing: per account, and per network address across every account (which stops
 * one address trying a common password against everyone).
 *
 * Each try leaves a marker *before* the password is checked, and a correct password takes it away. The
 * markers are separate objects, counted after ours is stored, so tries sent at the same moment can't slip
 * past the limit: whichever is stored last sees all the others. (One shared counter would lose counts, and
 * R2 only takes about one write a second to the same object.)
 *
 * Accounts and addresses appear only as a keyed hash (HMAC with AUTH_SECRET). Kept in R2, or data/ locally,
 * so every server instance sees the same tries.
 */
import { createHmac, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { isR2Configured, r2DeleteObject, r2ListObjectKeys, r2PutObjectUtf8 } from "@/lib/storage/r2";

const MAX_ACCOUNT_FAILURES = 5;
const MAX_ADDRESS_FAILURES = 20;
const WINDOW_MS = 15 * 60_000;
const R2_PREFIX = "auth/login-throttle/";
const FS_DIR = path.join(process.cwd(), "data", "login-throttle");

/** The caller's address as the host reports it. Vercel sets x-real-ip; x-forwarded-for is the fallback. */
export function clientAddress(request: Request): string {
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}

function scopeKey(kind: "address" | "account" | "email", value: string): string {
  const secret = process.env.AUTH_SECRET ?? "";
  return createHmac("sha256", secret).update(`login-throttle:${kind}:${value}`).digest("hex").slice(0, 40);
}

/** Tied to the password itself, so setting a new one (a reset, or create-admin) clears the lockout. */
function accountScope(account: { id: string; passwordHash: string }): string {
  return scopeKey("account", `${account.id}:${account.passwordHash}`);
}

/* ---------- markers: "<scope>/<time>-<random>" ---------- */

async function putMarker(marker: string): Promise<void> {
  if (isR2Configured()) return r2PutObjectUtf8(`${R2_PREFIX}${marker}`, "1");
  const file = path.join(FS_DIR, marker);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "1", "utf8");
}

async function deleteMarkers(markers: string[]): Promise<void> {
  await Promise.all(
    markers.map((m) => (isR2Configured() ? r2DeleteObject(`${R2_PREFIX}${m}`) : fs.rm(path.join(FS_DIR, m), { force: true })))
  );
}

async function listScope(scope: string): Promise<string[]> {
  if (isR2Configured()) return (await r2ListObjectKeys(`${R2_PREFIX}${scope}/`)).map((k) => k.slice(R2_PREFIX.length));
  const names = await fs.readdir(path.join(FS_DIR, scope)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [] as string[];
    throw error;
  });
  return names.map((name) => `${scope}/${name}`);
}

const markerTime = (marker: string) => Number(marker.split("/")[1]?.split("-")[0]);

/** This scope's markers from the last WINDOW_MS, oldest first. Older ones are cleared away. */
async function recentMarkers(scope: string): Promise<string[]> {
  const cutoff = Date.now() - WINDOW_MS;
  const all = await listScope(scope);
  const recent = all.filter((m) => markerTime(m) > cutoff);
  if (recent.length < all.length) {
    await deleteMarkers(all.filter((m) => !recent.includes(m))).catch(() => undefined);
  }
  return recent.sort((a, b) => markerTime(a) - markerTime(b));
}

/* ---------- tries ---------- */

export interface PasswordTry {
  /** Minutes until another try is allowed; 0 when this one may go ahead. */
  blockedMinutes: number;
  /** The password was right: forget this try, and the earlier wrong ones against the account. */
  succeeded: () => Promise<void>;
}

async function startTry(scope: string, max: number, clearEarlier: boolean): Promise<PasswordTry> {
  const mine = `${scope}/${Date.now()}-${randomBytes(6).toString("hex")}`;
  await putMarker(mine);
  const recent = await recentMarkers(scope);
  if (recent.length > max) {
    /* A refused try doesn't count, or trying again would keep the lock going for ever. */
    await deleteMarkers([mine]);
    const oldest = markerTime(recent[0]);
    return {
      blockedMinutes: Math.max(1, Math.ceil((oldest + WINDOW_MS - Date.now()) / 60_000)),
      succeeded: async () => undefined
    };
  }
  return { blockedMinutes: 0, succeeded: () => deleteMarkers(clearEarlier ? [...new Set([...recent, mine])] : [mine]) };
}

/** Call before checking any password. Counts against the address until `succeeded`. */
export function startAddressTry(address: string): Promise<PasswordTry> {
  return startTry(scopeKey("address", address), MAX_ADDRESS_FAILURES, false);
}

/** Call before checking an account's password. */
export function startAccountTry(account: { id: string; passwordHash: string }): Promise<PasswordTry> {
  return startTry(accountScope(account), MAX_ACCOUNT_FAILURES, true);
}

/** The same work for an email with no account, so the answer (and how long it takes) gives nothing away. */
export function startUnknownEmailTry(email: string): Promise<PasswordTry> {
  return startTry(scopeKey("email", email), MAX_ACCOUNT_FAILURES, true);
}

/** Which of these accounts are locked now, by id. */
export async function lockedAccountIds(accounts: Array<{ id: string; passwordHash: string }>): Promise<Set<string>> {
  const locked = await Promise.all(
    accounts.map(async (a) => ((await recentMarkers(accountScope(a))).length >= MAX_ACCOUNT_FAILURES ? a.id : null))
  );
  return new Set(locked.filter((id): id is string => id !== null));
}
