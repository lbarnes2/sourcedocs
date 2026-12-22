"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Callout, Field } from "@/app/components/ui";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/passwordRules";
import { readResponseError } from "@/lib/http/readError";

/** Where a one-time setup link lands: choose the admin's password (see lib/auth/setupLink.ts). */
export default function SetupPage() {
  const [code, setCode] = useState("");
  const [email, setEmail] = useState("");
  const [fromLink, setFromLink] = useState(false);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const readLink = () => {
      /* After the #, so the code is never sent in an address or kept in server logs. */
      const given = new URLSearchParams(window.location.hash.slice(1));
      const linkCode = given.get("code");
      if (!linkCode) return;
      setCode(linkCode);
      setEmail(given.get("email") ?? "");
      setFromLink(true);
      window.history.replaceState(window.history.state, "", window.location.pathname);
    };
    readLink();
    /* Opening the link while this page is already open only changes the part after the #. */
    window.addEventListener("hashchange", readLink);
    return () => window.removeEventListener("hashchange", readLink);
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (password !== repeat) {
      setError("The passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim(), password })
      });
      if (!response.ok) {
        setError(await readResponseError(response, "Your password couldn't be saved."));
        setBusy(false);
        return;
      }
      window.location.assign("/");
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <form className="login-card card" onSubmit={onSubmit}>
        <div className="login-brand">
          <span className="sidebar-brand-mark" aria-hidden>
            EC
          </span>
          <span>Event Collateral</span>
        </div>
        <h1 className="login-title">Choose your password</h1>
        {error ? <Callout tone="error">{error}</Callout> : null}
        {fromLink ? null : (
          <Field label="Setup code" hint="The part of your setup link between “code=” and “&”.">
            <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" required />
          </Field>
        )}
        {email ? (
          <Field label="Email">
            <input type="email" autoComplete="username" value={email} readOnly />
          </Field>
        ) : null}
        <Field label="Password" hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}>
          <input
            type="password"
            autoComplete="new-password"
            minLength={MIN_PASSWORD_LENGTH}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </Field>
        <Field label="Repeat password">
          <input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required />
        </Field>
        <button type="submit" className="btn-primary login-submit" disabled={busy}>
          {busy ? "Saving…" : "Save and sign in"}
        </button>
        <p className="login-help">Setup links work once and expire after 30 minutes.</p>
      </form>
    </main>
  );
}
