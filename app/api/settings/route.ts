import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { getAppSettings, updateAppSettings } from "@/lib/appSettings/store";
import { settingsForBrowser, settingsFromBrowser } from "@/lib/mazemap/link";
import { deleteMazemapCopies } from "@/lib/mazemap/snapshot";
import { appSettingsPatchSchema } from "@/lib/validation/appSettingsSchemas";
import type { AppSettings } from "@/types/appSettings";

export async function GET() {
  try {
    return NextResponse.json(settingsForBrowser(await getAppSettings()));
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not load settings.") }, { status: 500 });
  }
}

/** A setting being saved was changed by someone else since the page loaded it. */
class StaleSettingsError extends Error {
  constructor(readonly current: AppSettings) {
    super("These settings were changed in another window.");
  }
}

/**
 * Saves only the settings in `changes`, leaving the rest as they are now. `base` is each one as the page
 * last saw it: if any has been changed since, nothing is saved and the current settings come back (409).
 */
export const PATCH = logged(async (request: Request) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = appSettingsPatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid settings — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  const { changes, base } = parsed.data;
  try {
    const { before, settings } = await updateAppSettings((current) => {
      const seen = settingsForBrowser(current);
      const stale = (Object.keys(changes) as Array<keyof AppSettings>).some(
        (key) => JSON.stringify(seen[key]) !== JSON.stringify(base[key])
      );
      if (stale) throw new StaleSettingsError(seen);
      return settingsFromBrowser({ ...current, ...changes }, current);
    });
    const link = settings.mazemap?.link ?? null;
    if ((before.mazemap?.link ?? null) !== link) {
      // Saved copies of MazeMap made with a link that's gone (it may have shown rooms the new one doesn't).
      await deleteMazemapCopies(link).catch((error) => console.warn("MazeMap: couldn't delete old saved copies", error));
    }
    return NextResponse.json(settingsForBrowser(settings));
  } catch (error) {
    if (error instanceof StaleSettingsError) {
      return NextResponse.json({ error: error.message, settings: error.current }, { status: 409 });
    }
    return NextResponse.json({ error: errorMessage(error, "Could not save settings.") }, { status: 500 });
  }
});
