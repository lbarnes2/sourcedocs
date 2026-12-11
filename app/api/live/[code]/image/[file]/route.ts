import { NextResponse } from "next/server";
import { LIVE_HEADERS } from "@/lib/screens/live";
import { SCREEN_IMAGE_PREFIX, normalizeScreenCode } from "@/lib/screens/code";
import { getScreenByCode, getScreenImage } from "@/lib/screens/store";

type Ctx = { params: Promise<{ code: string; file: string }> };

/**
 * Public (no sign-in): one of the pictures a screen is showing. Only the screen's current slides are
 * served, so a link that's been replaced, or a slide that's been taken off, can't be fetched any more.
 */
export async function GET(_request: Request, context: Ctx) {
  const params = await context.params;
  const code = normalizeScreenCode(params.code);
  const screen = code ? await getScreenByCode(code).catch(() => null) : null;
  const key = `${SCREEN_IMAGE_PREFIX}${params.file}`;
  if (!screen || !screen.slides.some((slide) => slide.imageKey === key)) {
    return NextResponse.json({ error: "Not found." }, { status: 404, headers: LIVE_HEADERS });
  }
  const got = await getScreenImage(key).catch(() => null);
  if (!got) return NextResponse.json({ error: "Not found." }, { status: 404, headers: LIVE_HEADERS });
  return new NextResponse(Buffer.from(got.bytes), {
    status: 200,
    headers: {
      ...LIVE_HEADERS,
      "Content-Type": got.contentType,
      // A picture's key is never reused, so the TV can keep it for good.
      "Cache-Control": "private, max-age=31536000, immutable"
    }
  });
}
