"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Eye } from "lucide-react";
import { hasRole } from "@/lib/auth/roles";
import { onSignedOut } from "@/lib/http/signedOut";
import type { CurrentUser } from "@/types/auth";

const CurrentUserContext = createContext<CurrentUser | null>(null);

/** The signed-in user, or null while loading. */
export function useCurrentUser(): CurrentUser | null {
  return useContext(CurrentUserContext);
}

/**
 * What the signed-in user may change. Both are false until the user has loaded, so editing controls
 * never flash up for viewers. The server enforces the same rules; this only keeps the screens honest.
 * `viewOnly` is true only once the user is known to be a viewer: use it to decide not to warn about
 * unsaved changes, so nobody else goes without the warning because their account hasn't loaded.
 */
export function useAccess(): { user: CurrentUser | null; canEdit: boolean; isAdmin: boolean; viewOnly: boolean } {
  const user = useCurrentUser();
  const canEdit = user !== null && hasRole(user.role, "editor");
  return { user, canEdit, isAdmin: user?.role === "admin", viewOnly: user !== null && !canEdit };
}

const CHECK_EVERY_MS = 10 * 60_000;
const RETRY_AFTER_MS = [500, 2000];

/** The account, null when signed out. Throws when it couldn't be checked, after trying a few times. */
async function fetchAccount(): Promise<CurrentUser | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch("/api/auth/me", { cache: "no-store" });
      if (r.status === 401) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return ((await r.json()) as { user: CurrentUser }).user;
    } catch (error) {
      if (attempt >= RETRY_AFTER_MS.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS[attempt]));
    }
  }
}

/**
 * Loads the signed-in user when the page opens; signed out (deactivated, deleted or expired) goes to the
 * sign-in page. After that it checks again now and then while someone is working, which keeps the session
 * going. If the session ends anyway, the page stays as it is, with a note offering to sign in in a new tab.
 */
export function CurrentUserProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [failed, setFailed] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const loaded = useRef(false);
  const signedOutRef = useRef(false);
  const checking = useRef(false);
  const checkedAt = useRef(0);

  const check = useCallback(async () => {
    if (checking.current) return;
    checking.current = true;
    checkedAt.current = Date.now();
    try {
      const account = await fetchAccount();
      setFailed(false);
      if (account) {
        loaded.current = true;
        signedOutRef.current = false;
        setSignedOut(false);
        /* The same object while nothing has changed, so pages don't redraw. */
        setUser((u) => (JSON.stringify(u) === JSON.stringify(account) ? u : account));
      } else if (loaded.current) {
        signedOutRef.current = true;
        setSignedOut(true);
      } else {
        /* Clear the cookie first: a signed cookie for a deactivated account would otherwise
           bounce straight back from /login. */
        await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
        window.location.assign("/login");
      }
    } catch {
      /* Once the account has loaded, a check that fails can wait for the next one. */
      if (!loaded.current) setFailed(true);
    } finally {
      checking.current = false;
    }
  }, []);

  useEffect(() => {
    void check();
    const onActivity = () => {
      if (loaded.current && !signedOutRef.current && Date.now() - checkedAt.current > CHECK_EVERY_MS) void check();
    };
    /* Back from signing in in another tab. */
    const onFocus = () => {
      if (signedOutRef.current) void check();
    };
    const stopListening = onSignedOut(() => {
      signedOutRef.current = true;
      setSignedOut(true);
    });
    window.addEventListener("pointerdown", onActivity);
    window.addEventListener("keydown", onActivity);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      stopListening();
      window.removeEventListener("pointerdown", onActivity);
      window.removeEventListener("keydown", onActivity);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [check]);

  return (
    <CurrentUserContext.Provider value={user}>
      {signedOut ? (
        <div className="account-note" role="alert">
          <span>
            <strong>You&apos;ve been signed out.</strong> Your work is still on this page. Sign in in a new tab, then come
            back here and save.
          </span>
          <a className="btn btn-sm" href="/login" target="_blank" rel="noreferrer">
            Sign in
          </a>
        </div>
      ) : failed ? (
        <div className="account-note" role="alert">
          <span>
            <strong>Couldn&apos;t load your account.</strong> You can look around, but not save, until it loads.
          </span>
          <button
            type="button"
            className="btn-sm"
            onClick={() => {
              setFailed(false);
              void check();
            }}
          >
            Try again
          </button>
        </div>
      ) : null}
      {children}
    </CurrentUserContext.Provider>
  );
}

/** Shows its children only to people who can save (editors and admins). Hidden while the account loads. */
export function EditOnly({ children }: { children: ReactNode }) {
  const { canEdit } = useAccess();
  return canEdit ? <>{children}</> : null;
}

/** The strip at the top of every tool for viewers, so missing buttons don't look like a fault. */
export function ViewOnlyNote() {
  const { user, canEdit } = useAccess();
  if (!user || canEdit) return null;
  return (
    <div className="view-only-note" role="note">
      <Eye size={15} aria-hidden />
      <span>
        <strong>View only.</strong> You can open and print anything, but not save, change or delete. Ask an admin if you
        need to edit.
      </span>
    </div>
  );
}
