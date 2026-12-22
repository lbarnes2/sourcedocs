import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { recordActivity } from "@/lib/audit/activity";
import { describeRequest } from "@/lib/audit/describe";
import { clientAddress } from "@/lib/auth/loginThrottle";
import { isPublicPath, PASSWORD_CHANGE_PATHS, requiredRole } from "@/lib/auth/permissions";
import { hasRole } from "@/lib/auth/roles";
import { SESSION_COOKIE, sessionCookieOptions, sessionMatchesAccount, verifySession } from "@/lib/auth/session";
import { getUserByIdCached } from "@/lib/auth/userStore";
import type { StoredUser } from "@/types/auth";

function isApi(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function deny(request: NextRequest, status: 401 | 403, error: string): NextResponse {
  if (isApi(request.nextUrl.pathname)) return NextResponse.json({ error }, { status });
  if (status === 403) return new NextResponse(error, { status });
  const url = new URL("/login", request.url);
  const next = request.nextUrl.pathname + request.nextUrl.search;
  if (next !== "/") url.searchParams.set("next", next);
  return NextResponse.redirect(url);
}

/** Blocks other sites from submitting changes using a signed-in user's cookie. */
function isCrossSiteWrite(request: NextRequest): boolean {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  /* Browsers send this over HTTPS and on localhost, and pages can't fake it. */
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) return fetchSite !== "same-origin" && fetchSite !== "none";
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    /* The address the browser used. Not nextUrl.host: Next's own server calls itself localhost there,
       even when it was opened by IP address (an iPad on the same Wi-Fi, say). */
    return new URL(origin).host !== request.headers.get("host");
  } catch {
    return true;
  }
}

/**
 * Every page and API route needs a signed-in account, apart from the sign-in page itself and the
 * digital signage screens (see isPublicPath). Roles are checked against lib/auth/permissions.ts.
 */
export async function middleware(request: NextRequest, event: NextFetchEvent) {
  const { pathname } = request.nextUrl;

  if (isCrossSiteWrite(request)) {
    return NextResponse.json({ error: "Cross-site request blocked." }, { status: 403 });
  }

  /* Before anything that needs AUTH_SECRET, so TVs keep working whatever happens to sign-in. */
  if (isPublicPath(pathname) && pathname !== "/login") return NextResponse.next();

  let session;
  try {
    session = await verifySession(request.cookies.get(SESSION_COOKIE)?.value);
  } catch (error) {
    /* Missing AUTH_SECRET: fail closed rather than open. */
    console.error(error);
    return new NextResponse("Sign-in is not configured on this server.", { status: 500 });
  }

  /*
   * The live account, not the cookie, decides: a deactivated, deleted or re-roled account takes
   * effect within about 30 seconds (the user store's cache) on every page and route.
   */
  let user: StoredUser | null = null;
  if (session) {
    try {
      const s = session;
      user = await getUserByIdCached(s.uid, (u) => sessionMatchesAccount(s, u));
    } catch (error) {
      console.error(error);
      return new NextResponse("Accounts could not be loaded. Please try again shortly.", { status: 503 });
    }
    /* Deactivated, or signed out everywhere since this cookie was issued. */
    if (user && (!user.active || user.sessionVersion !== session.sv)) user = null;
  }

  if (pathname === "/login") {
    if (user) return NextResponse.redirect(new URL("/", request.url));
    return session ? signedOut(NextResponse.next()) : NextResponse.next();
  }

  if (!user) return session ? signedOut(deny(request, 401, "Please sign in.")) : deny(request, 401, "Please sign in.");
  if (user.mustChangePassword && !PASSWORD_CHANGE_PATHS.has(pathname)) {
    if (isApi(pathname)) return NextResponse.json({ error: "Please change your password first." }, { status: 403 });
    return NextResponse.redirect(new URL("/account", request.url));
  }
  if (!hasRole(user.role, requiredRole(pathname, request.method))) {
    /* What is allowed through is logged by its route, which knows how it turned out (lib/audit/logged.ts). */
    const action = describeRequest(request.method, pathname, user.id, "denied");
    if (action) {
      event.waitUntil(
        recordActivity({
          orgId: user.orgId,
          userId: user.id,
          who: user.name,
          action,
          method: request.method.toUpperCase(),
          path: pathname,
          address: clientAddress(request),
          outcome: "denied"
        })
      );
    }
    return deny(request, 403, "Your account does not have permission to do this.");
  }
  return NextResponse.next();
}

/** Clears a cookie that no longer belongs to a usable account. */
function signedOut(response: NextResponse): NextResponse {
  response.cookies.set(SESSION_COOKIE, "", sessionCookieOptions(0));
  return response;
}

export const config = {
  /* Node, not edge: the live account is read from R2 or data/users.json on each request. */
  runtime: "nodejs",
  /* Everything except Next's static build output and Vercel's analytics endpoints. */
  matcher: ["/((?!_next/static|_next/image|_vercel|favicon.ico).*)"]
};
