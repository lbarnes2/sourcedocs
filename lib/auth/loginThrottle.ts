/**
 * Failed sign-ins per network address, across every account. The per-account lockout stops guessing
 * one password; this stops one address trying a common password against every account.
 *
 * Addresses are stored only as a keyed hash (HMAC with AUTH_SECRET), never as the address itself.
 * Kept in R2 (or data/ locally) so every server instance sees the same counts.
 */
import { createHmac } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { isR2Configured, r2GetObjectUtf8, r2PutObjectUtf8 } from "@/lib/storage/r2";

const MAX_FAILURES = 20;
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

function addressKey(address: string): string {
  const secret = process.env.AUTH_SECRET ?? "";
  return createHmac("sha256", secret).update(`login-throttle:${address}`).digest("hex").slice(0, 40);
}

async function readFailures(key: string): Promise<number[]> {
  let raw: string | null = null;
  if (isR2Configured()) {
    raw = await r2GetObjectUtf8(`${R2_PREFIX}${key}.json`);
  } else {
    raw = await fs.readFile(path.join(FS_DIR, `${key}.json`), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  }
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { failures?: unknown };
    const cutoff = Date.now() - WINDOW_MS;
    return Array.isArray(parsed.failures)
      ? parsed.failures.filter((t): t is number => typeof t === "number" && t > cutoff)
      : [];
  } catch {
    return [];
  }
}

async function writeFailures(key: string, failures: number[]): Promise<void> {
  const body = JSON.stringify({ failures });
  if (isR2Configured()) {
    await r2PutObjectUtf8(`${R2_PREFIX}${key}.json`, body);
    return;
  }
  await fs.mkdir(FS_DIR, { recursive: true });
  await fs.writeFile(path.join(FS_DIR, `${key}.json`), body, "utf8");
}

/** Minutes until this address may try again, or 0 when it may sign in now. */
export async function addressBlockedMinutes(address: string): Promise<number> {
  const failures = await readFailures(addressKey(address));
  if (failures.length < MAX_FAILURES) return 0;
  const oldest = Math.min(...failures);
  return Math.max(1, Math.ceil((oldest + WINDOW_MS - Date.now()) / 60_000));
}

/** Counts a failed sign-in against this address. Never throws: a counting hiccup mustn't break sign-in. */
export async function recordAddressFailure(address: string): Promise<void> {
  try {
    const key = addressKey(address);
    const failures = await readFailures(key);
    /* Keep the list short: only the most recent MAX_FAILURES matter. */
    await writeFailures(key, [...failures, Date.now()].slice(-MAX_FAILURES));
  } catch (error) {
    console.error("Sign-in throttle: couldn't record a failure", error);
  }
}
