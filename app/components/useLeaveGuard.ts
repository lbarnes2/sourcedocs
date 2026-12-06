"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

export interface LeaveGuardOptions {
  /** A save is running: a link clicked meanwhile waits for it, then asks only if there's still something unsaved. */
  busy?: boolean;
  /**
   * Save the changes, false when they couldn't be. Left out on pages that can't save from here: OK then
   * leaves without saving.
   */
  save?: () => Promise<boolean>;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * While there are unsaved changes, following any link inside the app (the sidebar, breadcrumbs, Back)
 * asks first: the browser's own "Leave site?" warning only covers reloading or closing the tab.
 * With `save`, OK saves and carries on and Cancel stays; if the save fails, it asks again before leaving
 * without saving. Without it, OK leaves without saving. A link opened in a new tab is left alone.
 */
export function useLeaveGuard(dirty: boolean, message: string, options: LeaveGuardOptions = {}) {
  const router = useRouter();
  const latest = useRef({ dirty, message, ...options });
  latest.current = { dirty, message, ...options };
  /** A link is being followed (asking, saving): more clicks meanwhile are ignored. */
  const leaving = useRef(false);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const { dirty: unsaved, busy } = latest.current;
      if (!unsaved && !busy && !leaving.current) return;
      const link = (e.target instanceof Element ? e.target.closest("a[href]") : null) as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      // Ahead of the link's own handler, so it doesn't navigate.
      e.preventDefault();
      e.stopPropagation();
      if (leaving.current) return;
      leaving.current = true;
      void (async () => {
        try {
          // A save already running (the Save button, ⌘S) finishes first.
          for (let waited = 0; latest.current.busy && waited < 60_000; waited += 100) await pause(100);
          const now = latest.current;
          if (now.dirty) {
            if (!window.confirm(now.message)) return;
            // A save that can't happen (a room with no walls yet, say) shouldn't trap you on the page.
            if (now.save && !(await now.save()) && !window.confirm("Your changes couldn't be saved. Leave anyway and lose them?")) return;
          }
          router.push(`${url.pathname}${url.search}${url.hash}`);
        } finally {
          leaving.current = false;
        }
      })();
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [router]);
}
