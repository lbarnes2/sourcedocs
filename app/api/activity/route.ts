import { NextResponse } from "next/server";
import { listActivity } from "@/lib/audit/activity";
import { authorize } from "@/lib/auth/currentUser";
import { errorMessage } from "@/lib/http/errorMessage";

/** The organisation's activity log (admins only: see lib/auth/permissions.ts). */
export async function GET(request: Request) {
  const auth = await authorize(request);
  if (auth instanceof Response) return auth;
  const requested = Number(new URL(request.url).searchParams.get("days") ?? 7);
  const days = Number.isFinite(requested) ? Math.min(90, Math.max(1, Math.round(requested))) : 7;
  try {
    return NextResponse.json({ days, ...(await listActivity(auth.orgId, days)) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not load activity.") }, { status: 500 });
  }
}
