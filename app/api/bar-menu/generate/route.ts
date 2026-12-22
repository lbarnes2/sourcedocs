import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { getAppSettings } from "@/lib/appSettings/store";
import { resolveDisplayBackground } from "@/lib/displayBackgrounds/store";
import { BarMenuTooLongError, renderBarMenuPdf } from "@/lib/pdf/barMenuPdf";
import { barMenuGenerateBodySchema } from "@/lib/validation/barMenuSchemas";

export const POST = logged(async (request: Request) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = barMenuGenerateBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid menu — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  const { menu, displayBackgroundKey } = parsed.data;
  if (!menu.sections.some((s) => s.rows.length)) {
    return NextResponse.json({ error: "Tick at least one product to print a menu." }, { status: 400 });
  }
  try {
    const { defaultDisplayBackgroundKey, posterMargins } = await getAppSettings();
    const background = await resolveDisplayBackground([displayBackgroundKey, defaultDisplayBackgroundKey], posterMargins);
    const { bytes, warnings, size } = await renderBarMenuPdf(menu, background);
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="bar-menu.pdf"',
        "X-Generation-Warnings": encodeURIComponent(JSON.stringify(warnings)),
        "X-Bar-Menu-Font-Size": size.toFixed(1)
      }
    });
  } catch (error) {
    if (error instanceof BarMenuTooLongError) return NextResponse.json({ error: error.message }, { status: 422 });
    return NextResponse.json({ error: errorMessage(error, "Could not make the menu.") }, { status: 500 });
  }
});
