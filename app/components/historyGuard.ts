"use client";

/**
 * Lets a page with unsaved changes hear about the browser's Back and Forward before Next's router does.
 * Browsers call these listeners in the order they were added, so this one is added as the app loads: the
 * sidebar, which is on every page, imports this file. See useLeaveGuard, the only thing that uses it.
 */
type PopStateHandler = (event: PopStateEvent) => void;

let handler: PopStateHandler | null = null;

if (typeof window !== "undefined") {
  window.addEventListener("popstate", (event) => handler?.(event));
}

/** Hands Back and Forward to `next` until the returned function is called. */
export function guardHistory(next: PopStateHandler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}
