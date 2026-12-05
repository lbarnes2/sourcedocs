"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * While there are unsaved changes, following any link inside the app (the sidebar, breadcrumbs, Back)
 * asks to save them first: the browser's own "Leave site?" warning only covers reloading or closing the tab.
 * OK saves and carries on; Cancel stays on the page. If the save fails, it asks again before leaving
 * without saving. A link opened in a new tab is left alone.
 */
export function useLeaveGuard(dirty: boolean, save: () => Promise<boolean>, message: string) {
  const router = useRouter();
  const latest = useRef({ dirty, save, message });
  latest.current = { dirty, save, message };

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const { dirty: unsaved, save: saveNow, message: ask } = latest.current;
      if (!unsaved || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target instanceof Element ? e.target.closest("a[href]") : null) as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      // Ahead of the link's own handler, so it doesn't navigate.
      e.preventDefault();
      e.stopPropagation();
      void (async () => {
        if (!window.confirm(ask)) return;
        // A save that can't happen (a room with no walls yet, say) shouldn't trap you on the page.
        if (!(await saveNow()) && !window.confirm("Your changes couldn't be saved. Leave anyway and lose them?")) return;
        router.push(`${url.pathname}${url.search}${url.hash}`);
      })();
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [router]);
}
