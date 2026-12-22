/**
 * Tells the page that a request was refused because the session has ended, so the shell can offer a way
 * to sign in again without losing what's on screen (see CurrentUserProvider).
 */
const SIGNED_OUT_EVENT = "ec:signed-out";

export const SIGNED_OUT_MESSAGE = "You've been signed out, so that wasn't done. Sign in again in a new tab, then try again here.";

export function announceSignedOut(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
}

export function onSignedOut(listener: () => void): () => void {
  window.addEventListener(SIGNED_OUT_EVENT, listener);
  return () => window.removeEventListener(SIGNED_OUT_EVENT, listener);
}
