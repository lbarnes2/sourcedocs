import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { updateAppSettings } from "@/lib/appSettings/store";
import {
  BUILTIN_DISPLAY_BACKGROUND_KEY,
  deleteDisplayBackground,
  listDisplayBackgrounds,
  saveDisplayBackgroundUpload
} from "@/lib/displayBackgrounds/store";

export async function GET() {
  try {
    return NextResponse.json({ items: await listDisplayBackgrounds() });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not list backgrounds.") }, { status: 500 });
  }
}

export const POST = logged(async (request: Request) => {
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json({ error: "Expected multipart field \"file\" with image data." }, { status: 400 });
    }
    const { key, warning } = await saveDisplayBackgroundUpload(Buffer.from(await file.arrayBuffer()), file.name);
    return NextResponse.json({ ok: true, key, warning });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Upload failed.") }, { status: 400 });
  }
});

export const DELETE = logged(async (request: Request) => {
  const key = new URL(request.url).searchParams.get("key");
  if (!key) {
    return NextResponse.json({ error: "Missing key query parameter." }, { status: 400 });
  }
  try {
    await deleteDisplayBackground(key);
    /* Menus and signs that chose this poster fall back to their defaults; a default that was this poster is reset. */
    await updateAppSettings((settings) => {
      const posterMargins = { ...settings.posterMargins };
      delete posterMargins[key];
      return {
        ...settings,
        defaultDisplayBackgroundKey:
          settings.defaultDisplayBackgroundKey === key ? BUILTIN_DISPLAY_BACKGROUND_KEY : settings.defaultDisplayBackgroundKey,
        /* Signs go back to the coloured border. */
        defaultSignBackgroundKey: settings.defaultSignBackgroundKey === key ? null : settings.defaultSignBackgroundKey,
        posterMargins
      };
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Delete failed.") }, { status: 400 });
  }
});
