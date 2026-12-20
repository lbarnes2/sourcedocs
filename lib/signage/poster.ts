import { getAppSettings } from "@/lib/appSettings/store";
import { SIGN_BACKGROUND_BORDER } from "@/lib/displayBackgrounds/margins";
import { findDisplayBackground } from "@/lib/displayBackgrounds/store";
import type { SignPosterInput } from "@/lib/pdf/signageRender";

/**
 * The Empty Belly poster a sign prints on, or null for the coloured border.
 * `choice`: blank for the Settings default, `SIGN_BACKGROUND_BORDER`, or a poster key. A poster that has since
 * been deleted falls back to the default, and a deleted default to the border.
 */
export async function resolveSignPoster(choice: string | undefined): Promise<SignPosterInput | null> {
  if (choice === SIGN_BACKGROUND_BORDER) return null;
  const { defaultSignBackgroundKey, posterMargins } = await getAppSettings();
  const found = await findDisplayBackground([choice, defaultSignBackgroundKey], posterMargins);
  return found ? { bytes: found.bytes, margins: found.margins } : null;
}
