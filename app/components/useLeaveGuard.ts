"use client";

import { useAccess } from "@/app/components/CurrentUser";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { guardHistory } from "./historyGuard";

export interface LeaveGuardOptions {
  /** A save is running: a link clicked meanwhile waits for it, then asks only if there's still something unsaved. */
  busy?: boolean;
  /**
   * Save the changes, false when they couldn't be. Left out on pages that can't save from here: OK then
   * leaves without saving.
   */
  save?: () => Promise<boolean>;
}

/** The part of the browser's Navigation API used here (not in TypeScript's DOM types yet). */
interface NavigationLike {
  currentEntry: { key: string } | null;
  traverseTo(key: string): { committed: Promise<unknown>; finished: Promise<unknown> };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * While there are unsaved changes, following any link inside the app (the sidebar, breadcrumbs) or using
 * the browser's Back and Forward asks first: the browser's own "Leave site?" warning only covers reloading or closing the tab.
 * With `save`, OK saves and carries on and Cancel stays; if the save fails, it asks again before leaving
 * without saving. Without it, OK leaves without saving. A link opened in a new tab is left alone.
 * Back and Forward need the browser's Navigation API; one without it leaves without asking, as before.
 */
export function useLeaveGuard(dirtyIn: boolean, message: string, options: LeaveGuardOptions = {}) {
  /* Viewers can't save, so there's nothing to warn them about losing. */
  const { viewOnly } = useAccess();
  const dirty = dirtyIn && !viewOnly;
  const router = useRouter();
  const latest = useRef({ dirty, message, ...options });
  latest.current = { dirty, message, ...options };
  /** A link is being followed (asking, saving): more clicks meanwhile are ignored. */
  const leaving = useRef(false);

  useEffect(() => {
    /** Asks (and saves, where the page can) and then goes, unless the answer was to stay. */
    const askThen = async (go: () => void) => {
      if (leaving.current) return;
      leaving.current = true;
      try {
        // A save already running (the Save button, ⌘S) finishes first.
        for (let waited = 0; latest.current.busy && waited < 60_000; waited += 100) await pause(100);
        const now = latest.current;
        if (now.dirty) {
          if (!window.confirm(now.message)) return;
          // A save that can't happen (a room with no walls yet, say) shouldn't trap you on the page.
          if (now.save && !(await now.save()) && !window.confirm("Your changes couldn't be saved. Leave anyway and lose them?")) return;
        }
        go();
      } finally {
        leaving.current = false;
      }
    };
    const guarding = () => latest.current.dirty || Boolean(latest.current.busy) || leaving.current;

    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (!guarding()) return;
      const link = (e.target instanceof Element ? e.target.closest("a[href]") : null) as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      // The same page keeps its state, even when its address says which document is open.
      if (url.pathname === window.location.pathname) return;
      // Ahead of the link's own handler, so it doesn't navigate.
      e.preventDefault();
      e.stopPropagation();
      void askThen(() => router.push(`${url.pathname}${url.search}${url.hash}`));
    };
    window.addEventListener("click", onClick, true);

    // Back and Forward have already moved the address by the time a page hears of it. Keep that from the
    // router, so this page stays as it is, put the address back, and only then ask.
    const navigation = (window as unknown as { navigation?: NavigationLike }).navigation;
    const pagePath = window.location.pathname;
    let pageKey = navigation?.currentEntry?.key;
    /** Our own moves: "back" returns to this page unseen by the router, "go" is the one agreed to. */
    let moving: "back" | "go" | null = null;
    /** Where Back or Forward was heading. */
    let wantedKey = "";
    const traverse = (key: string, as: "back" | "go") => {
      moving = as;
      // Finishing is noticed in onPopState, which can come after `finished`. Only a move that fails ends here.
      const move = navigation?.traverseTo(key);
      move?.committed.catch(() => undefined);
      move?.finished.catch(() => {
        moving = null;
      });
    };
    const onPopState = (e: PopStateEvent) => {
      const key = navigation?.currentEntry?.key;
      if (!navigation || !key) return;
      if (moving === "go") {
        moving = null;
        return;
      }
      if (moving === "back") {
        e.stopImmediatePropagation();
        // Pressed again before getting back: still on the way.
        if (key !== pageKey) return;
        moving = null;
        const target = wantedKey;
        // Once this event is over, so the page is back in place behind the question.
        window.setTimeout(() => void askThen(() => traverse(target, "go")), 0);
        return;
      }
      if (window.location.pathname === pagePath) {
        pageKey = key;
        return;
      }
      if (!guarding() || !pageKey) return;
      e.stopImmediatePropagation();
      wantedKey = key;
      traverse(pageKey, "back");
    };
    // A new entry for this same page (a #link) becomes the one to come back to.
    const onEntryChange = () => {
      if (!moving && window.location.pathname === pagePath) pageKey = navigation?.currentEntry?.key ?? pageKey;
    };
    const navigationTarget = navigation as unknown as EventTarget | undefined;
    const releaseHistory = guardHistory(onPopState);
    navigationTarget?.addEventListener("currententrychange", onEntryChange);
    return () => {
      window.removeEventListener("click", onClick, true);
      releaseHistory();
      navigationTarget?.removeEventListener("currententrychange", onEntryChange);
    };
  }, [router]);
}
