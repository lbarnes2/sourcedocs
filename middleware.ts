import { NextResponse, type NextRequest } from "next/server";

/**
 * Optional sign-in for the whole app (pages and API). Off unless both `APP_USERNAME` and
 * `APP_PASSWORD` are set, so local use and deployments already behind an access gateway are unaffected.
 * Uses HTTP Basic auth: the browser asks once and remembers it for the session.
 */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Digital signage screens are opened by TVs that can't sign in. Their secret link code is what
 * protects them, so the screen page and the two endpoints it polls are left open. Nothing else is.
 */
function isPublicScreenPath(pathname: string): boolean {
  return /^\/screen\/[^/]+\/?$/.test(pathname) || /^\/api\/live\/[^/]+(\/image\/[^/]+)?\/?$/.test(pathname);
}

export function middleware(request: NextRequest) {
  const username = process.env.APP_USERNAME;
  const password = process.env.APP_PASSWORD;
  if (!username || !password) return NextResponse.next();
  if (isPublicScreenPath(request.nextUrl.pathname)) return NextResponse.next();

  const header = request.headers.get("authorization") ?? "";
  if (header.startsWith("Basic ")) {
    try {
      // Browsers send the name and password as UTF-8 (the realm asks for it), so accents and symbols match.
      const bytes = Uint8Array.from(atob(header.slice("Basic ".length)), (c) => c.charCodeAt(0));
      const decoded = new TextDecoder().decode(bytes);
      const at = decoded.indexOf(":");
      if (at >= 0 && timingSafeEqual(decoded.slice(0, at), username) && timingSafeEqual(decoded.slice(at + 1), password)) {
        return NextResponse.next();
      }
    } catch {
      /* malformed header: ask again */
    }
  }
  return new NextResponse("Sign in to use Event Collateral.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Event Collateral", charset="UTF-8"' }
  });
}

export const config = {
  // Everything except Next's own static files.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"]
};
