"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { SCREEN_HEARTBEAT_MS, SCREEN_POLL_MS } from "@/lib/screens/code";
import type { LiveScreenState, ScreenRotation } from "@/types";

/** Reload the whole page about twice a day, so a TV left on for days picks up app updates and frees memory. */
const RELOAD_AFTER_MS = 12 * 60 * 60 * 1000;
/** A check or picture that takes longer than this is given up on and tried again. */
const FETCH_TIMEOUT_MS = 15_000;
const IMAGE_LOAD_TIMEOUT_MS = 60_000;
/** Matches the fade-in in globals.css (`.screen-picture--in`). */
const FADE_MS = 600;

async function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { cache: "no-store", signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

type WakeLockLike = { release: () => Promise<void> };

/**
 * Full-screen picture for a TV. Polls for changes; a new picture is loaded in the background and
 * faded in over the old one, so the screen never goes blank. If a check fails (venue Wi-Fi drops),
 * the last picture stays up and it tries again next time.
 */
export function ScreenDisplay({ code, initial }: { code: string; initial: LiveScreenState | null }) {
  const [state, setState] = useState<LiveScreenState | null>(initial);
  const [gone, setGone] = useState(initial === null);
  const [shown, setShown] = useState<string | null>(initial?.imageUrl ?? null);
  const [previous, setPrevious] = useState<string | null>(null);

  const versionRef = useRef(initial?.version ?? "");
  const shownRef = useRef(shown);
  /** The picture being fetched in the background, and when that started. */
  const loadingRef = useRef<{ url: string; since: number } | null>(null);

  const apply = useCallback((next: LiveScreenState) => {
    if (next.version === versionRef.current) return;
    const url = next.imageUrl;
    // Same picture (only the name or rotation changed), or nothing to show: no loading needed.
    if (!url || url === shownRef.current) {
      loadingRef.current = null; // anything still loading is out of date now
      versionRef.current = next.version;
      setState(next);
      if (!url) setPrevious(null);
      shownRef.current = url;
      setShown(url);
      return;
    }
    // Already on its way, unless it has hung (then start again).
    const loading = loadingRef.current;
    if (loading?.url === url && Date.now() - loading.since < IMAGE_LOAD_TIMEOUT_MS) return;
    loadingRef.current = { url, since: Date.now() };
    const img = new Image();
    img.onload = () => {
      // A newer change arrived while this was loading: leave the screen to that one.
      if (loadingRef.current?.url !== url) return;
      loadingRef.current = null;
      versionRef.current = next.version;
      setState(next);
      setPrevious(shownRef.current);
      shownRef.current = url;
      setShown(url);
    };
    // Leave the version alone so the next check tries again.
    img.onerror = () => {
      if (loadingRef.current?.url === url) loadingRef.current = null;
    };
    img.src = url;
  }, []);

  // The old picture only sits under the new one while it fades in. Not left to the animation alone:
  // browsers skip animations in some states, and a see-through PNG would show the old sign through it.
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
    const liveUrl = `/api/live/${encodeURIComponent(code)}`;
    async function poll() {
      const beat = Date.now() - lastBeat >= SCREEN_HEARTBEAT_MS;
      try {
        // Give up on a check that hangs (flaky venue Wi-Fi), or the TV would stop checking for good.
        const res = await fetchWithTimeout(`${liveUrl}${beat ? "?beat=1" : ""}`);
        if (res.status === 404) {
          setGone(true);
          versionRef.current = "";
        } else if (res.ok) {
          if (beat) lastBeat = Date.now();
          setGone(false);
          apply((await res.json()) as LiveScreenState);
          // Reload only when the page itself answers, so a TV never ends up on a browser error page.
          if (Date.now() - started > RELOAD_AFTER_MS && (await fetchWithTimeout(window.location.href)).ok) {
            window.location.reload();
            return;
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
  }, [code, apply]);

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

  const rotation: ScreenRotation = state?.rotation ?? 0;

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
        <strong>{state?.name ?? "Screen"}</strong>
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
