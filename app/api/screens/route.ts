import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { createScreen, listScreensWithStatus } from "@/lib/screens/store";
import { createScreenSchema } from "@/lib/validation/screenSchemas";

export const dynamic = "force-dynamic";

/** Every screen, with when its TV last checked in. */
export async function GET() {
  try {
    return NextResponse.json({ screens: await listScreensWithStatus() });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not load screens.") }, { status: 500 });
  }
}

/** Add a screen; it gets its own link straight away. */
export const POST = logged(async (request: Request) => {
  const parsed = createScreenSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: errorMessage(parsed.error, "Invalid screen.") }, { status: 400 });
  try {
    const screen = await createScreen(parsed.data);
    return NextResponse.json({ screen: { ...screen, lastSeenAt: null } });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not add the screen.") }, { status: 400 });
  }
});
