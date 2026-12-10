import { NextResponse } from "next/server";
import { normalizeScreenCode } from "@/lib/screens/code";
import { LIVE_HEADERS, liveStateOf } from "@/lib/screens/live";
import { getScreenByCode, recordHeartbeat } from "@/lib/screens/store";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ code: string }> };

/**
 * Public (no sign-in): what a screen should show. The TV page polls this; with `?beat=1` it also
 * records that the TV is on, which the management page shows as online.
 */
export async function GET(request: Request, context: Ctx) {
  const code = normalizeScreenCode((await context.params).code);
  const screen = code ? await getScreenByCode(code).catch(() => undefined) : null;
  if (screen === undefined) {
    // Storage hiccup: the TV keeps showing what it has and asks again later.
    return NextResponse.json({ error: "Try again shortly." }, { status: 503, headers: LIVE_HEADERS });
  }
  if (!screen) return NextResponse.json({ error: "No screen uses this link." }, { status: 404, headers: LIVE_HEADERS });
  if (new URL(request.url).searchParams.get("beat") === "1") {
    await recordHeartbeat(screen.id).catch((error) => console.warn("Screens: couldn't record a check-in", error));
  }
  return NextResponse.json(liveStateOf(screen), { headers: LIVE_HEADERS });
}
