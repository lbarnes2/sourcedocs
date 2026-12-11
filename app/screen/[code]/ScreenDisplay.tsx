"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { SCREEN_HEARTBEAT_MS, SCREEN_POLL_MS, slideIndexAt } from "@/lib/screens/code";
import type { LiveScreenState, ScreenRotation } from "@/types";

/** Reload the whole page about twice a day, so a TV left on for days frees memory. */
const RELOAD_AFTER_MS = 12 * 60 * 60 * 1000;
/** A check or picture that takes longer than this is given up on and tried again. */
const FETCH_TIMEOUT_MS = 15_000;
const IMAGE_LOAD_TIMEOUT_MS = 60_000;
/** Matches the fade-in in globals.css (`.screen-picture--in`). */
const FADE_MS = 600;
/** A single slide is re-checked this often, in case its picture failed to load the first time. */
const RETRY_MS = 30_000;

type WakeLockLike = { release: () => Promise<void> };

async function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { cache: "no-store", signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

/** Reload only when the page itself answers, so a TV never ends up on a browser error page. */
async function reloadIfReachable() {
  try {
    if ((await fetchWithTimeout(window.location.href)).ok) window.location.reload();
  } catch {
    // Try again at the next check.
  }
}

/**
 * Full-screen slides for a TV. Each slide is loaded in the background and faded in over the one
 * before, so the screen never goes blank. Slides change on the clock (every N seconds since
 * midnight 1970), so TVs showing the same screen, or screens with the same timing, change together.
 * The page checks for changes every 30 seconds; if a check fails (venue Wi-Fi drops) it carries on
 * with what it has.
 */
export function ScreenDisplay({ code, initial }: { code: string; initial: LiveScreenState | null }) {
  const [live, setLive] = useState<LiveScreenState | null>(initial);
  const [gone, setGone] = useState(initial === null);
  const [shown, setShown] = useState<string | null>(initial?.slides[0] ?? null);
  const [previous, setPrevious] = useState<string | null>(null);

  const liveRef = useRef(initial);
  /** True until the first slide is up: on a freshly loaded page it just appears, without a fade. */
  const freshRef = useRef(true);
  const shownRef = useRef(shown);
  /** The picture being fetched in the background, and when that started. */
  const loadingRef = useRef<{ url: string; since: number } | null>(null);

  // Show a slide: load it in the background, then fade it in (or, `instant`, just swap it in).
  const goToRef = useRef((url: string, instant: boolean) => {
    if (url === shownRef.current) {
      loadingRef.current = null; // anything still loading is out of date now
      return;
    }
    // Already on its way, unless it has hung (then start again).
    const loading = loadingRef.current;
    if (loading?.url === url && Date.now() - loading.since < IMAGE_LOAD_TIMEOUT_MS) return;
    loadingRef.current = { url, since: Date.now() };
    const img = new Image();
    img.onload = () => {
      // Something newer was asked for while this loaded: leave the screen to that.
      if (loadingRef.current?.url !== url) return;
      loadingRef.current = null;
      setPrevious(instant ? null : shownRef.current);
      shownRef.current = url;
      setShown(url);
    };
    // Keep showing what's there; the next turn tries again.
    img.onerror = () => {
      if (loadingRef.current?.url === url) loadingRef.current = null;
    };
    img.src = url;
  });

  // Step through the slides on the clock. Restarts whenever the slides or timing change.
  useEffect(() => {
    const slides = live?.slides ?? [];
    if (!slides.length) {
      loadingRef.current = null;
      shownRef.current = null;
      setShown(null);
      setPrevious(null);
      return;
    }
    const ms = (live?.slideSeconds ?? 10) * 1000;
    let timer: number | undefined;
    const turn = () => {
      const now = Date.now();
      const index = slideIndexAt(now, slides.length, ms);
      goToRef.current(slides[index], freshRef.current);
      freshRef.current = false;
      if (slides.length > 1) {
        // Fetch the next slide now so it's ready (pictures are cached for good) when its turn comes.
        new Image().src = slides[(index + 1) % slides.length];
        timer = window.setTimeout(turn, ms - (now % ms) + 30);
      } else {
        timer = window.setTimeout(turn, RETRY_MS);
      }
    };
    turn();
    return () => window.clearTimeout(timer);
  }, [live]);

  // The old picture only sits under the new one while it fades in. Not left to the animation alone:
  // browsers skip animations in some states, and a see-through PNG would show the old slide through it.
  useEffect(() => {
    if (!previous) return;
    const timer = window.setTimeout(() => setPrevious(null), FADE_MS + 400);
    return () => window.clearTimeout(timer);
  }, [previous]);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let lastBeat = 0;
    const started = Date.now();
    const build = initial?.build;
    const liveUrl = `/api/live/${encodeURIComponent(code)}`;
    async function poll() {
      const beat = Date.now() - lastBeat >= SCREEN_HEARTBEAT_MS;
      try {
        // Give up on a check that hangs (flaky venue Wi-Fi), or the TV would stop checking for good.
        const res = await fetchWithTimeout(`${liveUrl}${beat ? "?beat=1" : ""}`);
        if (res.status === 404) {
          setGone(true);
          liveRef.current = null;
          setLive(null);
        } else if (res.ok) {
          if (beat) lastBeat = Date.now();
          setGone(false);
          const next = (await res.json()) as LiveScreenState;
          if (next.version !== liveRef.current?.version) {
            liveRef.current = next;
            setLive(next);
          }
          // A new version of the app was deployed, or the page has been up for half a day: start afresh.
          if ((build && next.build !== build) || Date.now() - started > RELOAD_AFTER_MS) {
            await reloadIfReachable();
          }
        }
      } catch {
        // Offline for now: keep showing what's there.
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), SCREEN_POLL_MS);
    }
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [code, initial?.build]);

  // Ask the device not to dim or sleep while the page is showing (where browsers allow it).
  useEffect(() => {
    let lock: WakeLockLike | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLockLike> } };
    async function request() {
      if (document.visibilityState !== "visible" || !nav.wakeLock) return;
      try {
        lock = await nav.wakeLock.request("screen");
      } catch {
        lock = null;
      }
    }
    void request();
    document.addEventListener("visibilitychange", request);
    return () => {
      document.removeEventListener("visibilitychange", request);
      void lock?.release().catch(() => undefined);
    };
  }, []);

  // Click, Enter (a remote's OK button) or F toggles full screen.
  useEffect(() => {
    function toggle() {
      if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
      else void document.documentElement.requestFullscreen?.().catch(() => undefined);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Enter" || e.key === "f" || e.key === "F") toggle();
    }
    document.addEventListener("click", toggle);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", toggle);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const rotation: ScreenRotation = live?.rotation ?? 0;

  let body: ReactNode;
  if (gone) {
    body = (
      <div className="screen-message">
        <strong>This screen link isn’t in use</strong>
        <span>It may have been replaced with a new link. Check the screen in Signage › Digital signage.</span>
      </div>
    );
  } else if (shown) {
    body = (
      <>
        {previous ? <img key={previous} className="screen-picture" src={previous} alt="" /> : null}
        <img
          key={shown}
          className={previous ? "screen-picture screen-picture--in" : "screen-picture"}
          src={shown}
          alt=""
        />
      </>
    );
  } else {
    body = (
      <div className="screen-message">
        <strong>{live?.name ?? "Screen"}</strong>
        <span>Waiting for a sign</span>
      </div>
    );
  }

  return (
    <div className="screen-root">
      <div className={`screen-stage screen-stage--r${rotation}`}>{body}</div>
    </div>
  );
}
