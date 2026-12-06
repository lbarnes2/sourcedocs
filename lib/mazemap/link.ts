/**
 * A saved MazeMap link as the browser sees it. A share link pasted in full (rather than a link.mazemap.com
 * short link) carries its view token in the address: that stays on the server, and the browser gets the
 * link with the token blanked. Saving settings with the blanked link back keeps the stored one.
 */
import type { AppSettings } from "@/types/appSettings";

const TOKEN_PARAM = /(view_access_token=)[^&#\s]+/gi;

export function maskMazemapLink(link: string): string {
  return link.replace(TOKEN_PARAM, "$1hidden");
}

/** Settings for the browser: the MazeMap link without its view token. */
export function settingsForBrowser(settings: AppSettings): AppSettings {
  return settings.mazemap ? { ...settings, mazemap: { ...settings.mazemap, link: maskMazemapLink(settings.mazemap.link) } } : settings;
}

/** Settings sent back from the browser: a MazeMap link it only saw blanked is the stored one. */
export function settingsFromBrowser(incoming: AppSettings, stored: AppSettings): AppSettings {
  const link = incoming.mazemap?.link;
  const kept = stored.mazemap?.link;
  if (!incoming.mazemap || !link || !kept || link === kept || link !== maskMazemapLink(kept)) return incoming;
  return { ...incoming, mazemap: { ...incoming.mazemap, link: kept } };
}
