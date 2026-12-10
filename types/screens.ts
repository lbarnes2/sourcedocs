/**
 * Digital signage: a screen is one TV (or any browser) that shows a sign full screen at its own
 * permanent link, `/screen/<code>`. The TV is set up once; what it shows is changed from the app.
 */

/** Degrees the picture is turned on the TV: 0, or 90 / 270 for a TV hung on its side. */
export type ScreenRotation = 0 | 90 | 270;

/** What a screen is showing: one image, published from a sign or uploaded. */
export interface ScreenContent {
  /** Storage key under `screen-images/`; a new key each time something is published. */
  imageKey: string;
  /** What it is, for people managing screens (e.g. "One-off sign: Gala Dinner"). */
  title: string;
  width: number;
  height: number;
  publishedAt: string;
}

export interface SignageScreen {
  id: string;
  name: string;
  /** The secret part of the screen's link. A new code turns the old link off. */
  code: string;
  venueId?: string;
  rotation: ScreenRotation;
  content: ScreenContent | null;
  createdAt: string;
  updatedAt: string;
}

/** A screen as the management page sees it, with when its TV last checked in. */
export interface SignageScreenWithStatus extends SignageScreen {
  lastSeenAt: string | null;
}

/** What the TV's page polls for: enough to tell whether to swap the picture. */
export interface LiveScreenState {
  name: string;
  /** Changes whenever the picture or rotation changes. */
  version: string;
  rotation: ScreenRotation;
  /** Path of the current picture, or null when nothing is showing. */
  imageUrl: string | null;
}
