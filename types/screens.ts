/**
 * Digital signage: a screen is one TV (or any browser) that shows signs full screen at its own
 * permanent link, `/screen/<code>`. The TV is set up once; what it shows is changed from the app.
 * A screen shows one slide, or several in turn as a slide show.
 */

/** Degrees the picture is turned on the TV: 0, or 90 / 270 for a TV hung on its side. */
export type ScreenRotation = 0 | 90 | 270;

/** One picture on a screen, published from a sign or uploaded. */
export interface ScreenSlide {
  id: string;
  /** Storage key under `screen-images/`; a new key each time something is published. */
  imageKey: string;
  /** What it is, for people managing screens (e.g. "Single sign: Gala Dinner"). */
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
  /** Shown in this order, each for `slideSeconds`; one slide just stays up. Empty: the screen waits. */
  slides: ScreenSlide[];
  slideSeconds: number;
  createdAt: string;
  updatedAt: string;
}

/** A screen as the management page sees it, with when its TV last checked in. */
export interface SignageScreenWithStatus extends SignageScreen {
  lastSeenAt: string | null;
}

/** What the TV's page polls for: enough to tell whether anything changed. */
export interface LiveScreenState {
  name: string;
  /** Changes whenever the slides, timing, rotation or name change. */
  version: string;
  rotation: ScreenRotation;
  /** Paths of the slides' pictures, in order. */
  slides: string[];
  slideSeconds: number;
  /**
   * The first slide, for TV pages loaded before slide shows existed (they only know this field).
   * They keep working, showing the first slide, until they reload themselves.
   */
  imageUrl: string | null;
  /** Which deployment answered; a TV reloads when it changes, to pick up new versions of its page. */
  build: string;
}
