import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/http/errorMessage";
import { getAppSettings, saveAppSettings } from "@/lib/appSettings/store";
import { deleteMazemapCopies } from "@/lib/mazemap/snapshot";
import { appSettingsSchema } from "@/lib/validation/appSettingsSchemas";

export async function GET() {
  try {
    return NextResponse.json(await getAppSettings());
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not load settings.") }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = appSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid settings — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  try {
    const before = await getAppSettings();
    await saveAppSettings(parsed.data);
    const link = parsed.data.mazemap?.link ?? null;
    if ((before.mazemap?.link ?? null) !== link) {
      // Saved copies of MazeMap made with a link that's gone (it may have shown rooms the new one doesn't).
      await deleteMazemapCopies(link).catch((error) => console.warn("MazeMap: couldn't delete old saved copies", error));
    }
    return NextResponse.json(parsed.data);
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not save settings.") }, { status: 500 });
  }
}
