import { NextResponse } from "next/server";
import { recordActivity } from "@/lib/audit/activity";
import { getCurrentUser } from "@/lib/auth/currentUser";
import { clientAddress } from "@/lib/auth/loginThrottle";
import { SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/session";

export async function POST(request: Request) {
  const user = await getCurrentUser().catch(() => null);
  if (user) {
    await recordActivity({
      orgId: user.orgId,
      userId: user.id,
      who: user.name,
      action: "Signed out",
      method: "POST",
      path: "/api/auth/logout",
      address: clientAddress(request),
      outcome: "ok"
    });
  }
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE, "", sessionCookieOptions(0));
  return response;
}
