/**
 * Signed session cookie. Uses Web Crypto only, so it runs in middleware (edge) and route handlers alike.
 * Cookie value: base64url(JSON payload) + "." + base64url(HMAC-SHA256(payload, AUTH_SECRET)).
 */
import { isRole, type Role } from "@/lib/auth/roles";

export const SESSION_COOKIE = "ec_session";
/** A session ends this long after it was last used: it's renewed while someone is working (see /api/auth/me). */
export const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;
/** However busy it is, a session ends this long after signing in, so a copied cookie can't be kept alive for ever. */
const SESSION_LIMIT_SECONDS = 7 * 24 * 60 * 60;
/** Renewed once this much of it has gone. */
const RENEW_AFTER_SECONDS = 30 * 60;

export interface SessionPayload {
  uid: string;
  name: string;
  role: Role;
  /** Must change password before doing anything else. */
  mcp: boolean;
  /** The account's sessionVersion when this cookie was issued. */
  sv: number;
  /** When this sign-in began, seconds since epoch. Kept when the cookie is renewed. */
  since: number;
  /** Expiry, seconds since epoch. */
  exp: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let keyPromise: Promise<CryptoKey> | null = null;
let keySecret: string | null = null;

function authSecret(): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("AUTH_SECRET is not set (needs at least 32 characters).");
  }
  return secret;
}

function hmacKey(): Promise<CryptoKey> {
  const secret = authSecret();
  if (!keyPromise || keySecret !== secret) {
    keySecret = secret;
    keyPromise = crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"]
    );
  }
  return keyPromise;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function expiryFor(since: number): number {
  return Math.min(Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SECONDS, since + SESSION_LIMIT_SECONDS);
}

/** True when renewing the cookie now would keep the session going usefully longer. */
export function sessionNeedsRenewal(session: SessionPayload): boolean {
  return expiryFor(session.since) - session.exp >= RENEW_AFTER_SECONDS;
}

/** `since` is left out for a new sign-in. */
export async function signSession(payload: Omit<SessionPayload, "exp" | "since"> & { since?: number }): Promise<string> {
  const since = payload.since ?? Math.floor(Date.now() / 1000);
  const full: SessionPayload = { ...payload, since, exp: expiryFor(since) };
  const body = toBase64Url(encoder.encode(JSON.stringify(full)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), encoder.encode(body)));
  return `${body}.${toBase64Url(sig)}`;
}

/** Returns the payload when the cookie is authentic and unexpired, otherwise null. */
export async function verifySession(token: string | undefined | null): Promise<SessionPayload | null> {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
  const body = token.slice(0, dot);
  try {
    const ok = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(),
      fromBase64Url(token.slice(dot + 1)),
      encoder.encode(body)
    );
    if (!ok) return null;
    const parsed = JSON.parse(decoder.decode(fromBase64Url(body))) as Partial<SessionPayload>;
    if (typeof parsed.uid !== "string" || typeof parsed.name !== "string" || !isRole(parsed.role)) return null;
    if (typeof parsed.mcp !== "boolean") return null;
    if (typeof parsed.sv !== "number") return null;
    if (typeof parsed.since !== "number") return null;
    if (typeof parsed.exp !== "number" || parsed.exp * 1000 <= Date.now()) return null;
    return parsed as SessionPayload;
  } catch {
    return null;
  }
}

/** True while the cookie still says what the account says; otherwise the account record should be re-read. */
export function sessionMatchesAccount(
  session: SessionPayload,
  account: { role: Role; name: string; mustChangePassword: boolean; sessionVersion: number }
): boolean {
  return (
    session.role === account.role &&
    session.name === account.name &&
    session.mcp === account.mustChangePassword &&
    session.sv === account.sessionVersion
  );
}

export function sessionCookieOptions(maxAge = SESSION_MAX_AGE_SECONDS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge
  };
}
