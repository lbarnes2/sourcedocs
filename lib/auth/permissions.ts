/**
 * Minimum role for each request. The middleware enforces this for every request; write routes
 * re-check the live account as well.
 *
 * Roles: viewers read everything and print; editors also save, change and delete; admins also
 * change Settings and manage accounts. A new route is editor-only for writes unless listed here.
 */
import type { Role } from "@/lib/auth/roles";

/** Routes reachable without a session. */
const PUBLIC_PATHS = new Set(["/login", "/setup", "/api/auth/login", "/api/auth/logout", "/api/auth/setup"]);

/**
 * Digital signage screens are opened by TVs that can't sign in. Their secret link code is what
 * protects them, so the screen page and the two endpoints it polls are left open.
 */
const PUBLIC_SCREEN_PATTERNS = [/^\/screen\/[^/]+\/?$/, /^\/api\/live\/[^/]+(\/image\/[^/]+)?\/?$/];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname) || PUBLIC_SCREEN_PATTERNS.some((re) => re.test(pathname));
}

/** All a user may reach while they still have to replace a temporary password. */
export const PASSWORD_CHANGE_PATHS = new Set(["/account", "/api/auth/me", "/api/auth/password", "/api/auth/logout"]);

/** POST routes that only render a PDF and store nothing, so viewers may use them. */
const RENDER_ONLY_POSTS = [
  /^\/api\/generate$/,
  /^\/api\/buffet-menu\/generate$/,
  /^\/api\/bar-menu\/generate$/,
  /^\/api\/floorplans\/generate$/,
  /^\/api\/signage\/generate$/,
  /^\/api\/signage\/general$/,
  /^\/api\/venues\/[^/]+\/summary$/
];

/** Writes under these prefixes are admin-only. MazeMap connect only checks a link for the Settings page. */
const ADMIN_WRITE_PREFIXES = ["/api/settings", "/api/buffet-menu/settings", "/api/mazemap/connect", "/api/users"];

/** Readable by admins only, not just writable. */
const ADMIN_READ_PREFIXES = ["/api/users", "/api/activity"];

function underPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function requiredRole(pathname: string, method: string): Role {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (underPrefix(path, ADMIN_READ_PREFIXES)) return "admin";
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return "viewer";
  if (m === "POST" && RENDER_ONLY_POSTS.some((re) => re.test(path))) return "viewer";
  /* Any signed-in user may sign out or change their own password. */
  if (path.startsWith("/api/auth/")) return "viewer";
  if (underPrefix(path, ADMIN_WRITE_PREFIXES)) return "admin";
  return "editor";
}
