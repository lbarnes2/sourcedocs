"use client";

import Link from "next/link";
import { MonitorPlay } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Callout, Field, Modal, Segmented } from "@/app/components/ui";
import { renderPdfPageToPng } from "@/lib/pdf/pdfToPngExport";
import {
  type SendMode,
  fetchScreens,
  pdfPageToScreenPicture,
  screenIsPortrait,
  screenStatus,
  screenStatusBadgeClass,
  sendPictureToScreens,
  slidesSummary
} from "@/lib/screens/client";
import type { PaperOrientation, SignageScreen, SignageScreenWithStatus } from "@/types";

/** One sign in the PDF that can be sent. */
export type SendablePage = { pageNumber: number; label: string; orientation: PaperOrientation };

const LAST_SCREENS_KEY = "digitalSignage.lastScreens";
const LAST_MODE_KEY = "digitalSignage.lastMode";

const MODE_OPTIONS: Array<{ value: SendMode; label: string; title: string }> = [
  { value: "add", label: "Add as a slide", title: "Goes on the end of each screen's slide show" },
  { value: "replace", label: "Replace all slides", title: "Each screen shows only this from now on" }
];

function readStored<T>(key: string, fallback: T, valid: (v: unknown) => v is T): T {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return valid(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private window or storage blocked: only the convenience is lost.
  }
}

const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isMode = (v: unknown): v is SendMode => v === "add" || v === "replace";

/**
 * Put a 16:9 sign on one or more digital signage screens, as an extra slide or instead of what's
 * there. Each sign is drawn as a 4K picture in the browser (as PNG export does) and uploaded once;
 * every chosen TV picks it up at its next check. From a sign pack, several signs can go at once.
 */
export function SendToScreenDialog({
  title,
  loadPdf,
  pages: pagesProp,
  onClose
}: {
  /** What the sign is, shown on the Digital signage page (e.g. "Single sign: Gala Dinner"). */
  title: string;
  loadPdf: () => Promise<Blob>;
  /** The signs in the PDF to choose from; one entry means no choice is shown. */
  pages: SendablePage[];
  onClose: () => void;
}) {
  // Fixed when the dialog opens, like the PDF itself.
  const [pages] = useState(pagesProp);
  const [screens, setScreens] = useState<SignageScreenWithStatus[] | null>(null);
  const [pdf, setPdf] = useState<Blob | null>(null);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [pageNumbers, setPageNumbers] = useState<number[]>(pages[0] ? [pages[0].pageNumber] : []);
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<SendMode>(() => readStored(LAST_MODE_KEY, "add", isMode));
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<string | null>(null);
  const [done, setDone] = useState<SignageScreen[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchScreens()
      .then((list) => {
        if (cancelled) return;
        setScreens(list);
        const ids = new Set(list.map((s) => s.id));
        const last = readStored(LAST_SCREENS_KEY, [], isStringList).filter((id) => ids.has(id));
        setSelected(last.length ? last : list.length === 1 ? [list[0].id] : []);
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Could not load screens."));
    loadPdf()
      .then((blob) => !cancelled && setPdf(blob))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Could not make the sign."));
    return () => {
      cancelled = true;
    };
    // The dialog makes the sign once, as it was when the dialog opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Thumbnails, only when there's a choice of sign.
  useEffect(() => {
    if (!pdf || pages.length < 2) return;
    let cancelled = false;
    const urls: string[] = [];
    void (async () => {
      for (const page of pages) {
        try {
          const { blob } = await renderPdfPageToPng(pdf, page.pageNumber, 0.4);
          if (cancelled) return;
          const url = URL.createObjectURL(blob);
          urls.push(url);
          setThumbs((t) => ({ ...t, [page.pageNumber]: url }));
        } catch {
          // A missing thumbnail still leaves the label to choose by.
        }
      }
    })();
    return () => {
      cancelled = true;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [pdf, pages]);

  // In pack order, whatever order they were picked in.
  const chosen = useMemo(() => pages.filter((p) => pageNumbers.includes(p.pageNumber)), [pages, pageNumbers]);

  /** Screens hung the other way from some of the chosen signs, and how many signs that is. */
  const mismatched = useMemo(
    () =>
      (screens ?? [])
        .filter((s) => selected.includes(s.id))
        .map((screen) => {
          const hangs = screenIsPortrait(screen.rotation) ? "portrait" : "landscape";
          return { screen, hangs, signs: chosen.filter((p) => p.orientation !== hangs).length };
        })
        .filter((m) => m.signs > 0),
    [screens, selected, chosen]
  );
  const allMismatched = mismatched.every((m) => m.signs === chosen.length && m.hangs === mismatched[0].hangs);

  async function send() {
    if (!pdf || !chosen.length || !selected.length) return;
    setError("");
    let sent = 0;
    try {
      let updated: SignageScreen[] = [];
      for (const [i, page] of chosen.entries()) {
        setProgress(chosen.length > 1 ? `Sending ${i + 1} of ${chosen.length}…` : "Sending…");
        const picture = await pdfPageToScreenPicture(pdf, page.pageNumber);
        const label = pages.length > 1 ? `${title} · ${page.label}` : title;
        // Replacing with several signs: the first replaces, the rest join it.
        updated = await sendPictureToScreens(picture, selected, label, mode === "replace" && i > 0 ? "add" : mode);
        sent += 1;
      }
      writeStored(LAST_SCREENS_KEY, selected);
      writeStored(LAST_MODE_KEY, mode);
      setDone(updated);
    } catch (e) {
      const reason = e instanceof Error ? e.message : "Could not send to the screen.";
      if (sent > 0) {
        // Leave only the signs that didn't go, so trying again doesn't put the others up twice (or take them off).
        setPageNumbers(chosen.slice(sent).map((p) => p.pageNumber));
        setMode("add");
        setError(`${sent} of ${chosen.length} signs went up, then: ${reason} The rest are still chosen, so you can try again.`);
      } else {
        setError(reason);
      }
    } finally {
      setProgress(null);
    }
  }

  function toggle(list: string[], id: string, on: boolean): string[] {
    return on ? [...list, id] : list.filter((x) => x !== id);
  }

  if (done) {
    const signs = chosen.length === 1 ? "The sign" : `The ${chosen.length} signs`;
    return (
      <Modal
        title={mode === "add" ? "Added to screens" : "Sent to screens"}
        onClose={onClose}
        size="sm"
        footer={
          <button type="button" className="btn-primary" onClick={onClose}>
            Done
          </button>
        }
      >
        <div className="stack stack--sm">
          <p>
            {signs} will show on {done.map((s) => s.name).join(", ")} within about 30 seconds
            {done.some((s) => s.slides.length > chosen.length) ? ", in turn with the other slides" : ""}.
          </p>
          {mode === "add" ? (
            <ul className="screen-help">
              {done.map((s) => (
                <li key={s.id}>
                  {s.name}: {slidesSummary(s)}
                </li>
              ))}
            </ul>
          ) : null}
          <p>
            Change the order or remove slides in{" "}
            <Link className="text-link" href="/signage/digital">
              Digital signage
            </Link>
            .
          </p>
        </div>
      </Modal>
    );
  }

  const count = chosen.length;
  const verb = mode === "add" ? "Add" : "Replace with";
  const sendLabel = progress ?? (!pdf && !error ? "Making the sign…" : `${verb} ${count > 1 ? `${count} signs` : "this sign"}`);

  return (
    <Modal
      title="Add to screen"
      onClose={onClose}
      size={pages.length > 1 ? "lg" : "md"}
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={progress !== null || !pdf || !selected.length || !count}
            onClick={() => void send()}
          >
            <MonitorPlay size={16} aria-hidden />
            {sendLabel}
          </button>
        </>
      }
    >
      <div className="stack">
        {pages.length > 1 ? (
          <div className="stack stack--sm">
            <strong>Which signs</strong>
            <div className="send-screen-pages">
              {pages.map((p) => {
                const on = pageNumbers.includes(p.pageNumber);
                return (
                  <button
                    key={p.pageNumber}
                    type="button"
                    className="send-screen-page"
                    aria-pressed={on}
                    onClick={() =>
                      setPageNumbers((list) => (on ? list.filter((n) => n !== p.pageNumber) : [...list, p.pageNumber]))
                    }
                  >
                    {thumbs[p.pageNumber] ? <img src={thumbs[p.pageNumber]} alt="" /> : <span className="send-screen-page-blank" />}
                    <span>{p.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {screens == null ? (
          error ? null : <p className="text-muted">Loading screens…</p>
        ) : screens.length === 0 ? (
          <Callout>
            There are no screens yet. Add one for each TV in{" "}
            <Link className="text-link" href="/signage/digital">
              Digital signage
            </Link>
            , then come back to send this sign.
          </Callout>
        ) : (
          <>
            <div className="stack stack--sm">
              <strong>Show on</strong>
              <ul className="send-screen-list">
                {screens.map((s) => {
                  const status = screenStatus(s.lastSeenAt);
                  return (
                    <li key={s.id}>
                      <label className="send-screen-row">
                        <input
                          type="checkbox"
                          checked={selected.includes(s.id)}
                          onChange={(e) => setSelected((list) => toggle(list, s.id, e.target.checked))}
                        />
                        <span className="send-screen-row-text">
                          <span>{s.name}</span>
                          <span className="field-hint">{s.slides.length ? `Now: ${slidesSummary(s)}` : "Nothing showing"}</span>
                        </span>
                        <span className={screenStatusBadgeClass(status)}>
                          {status.kind === "online" ? "Online" : status.kind === "never" ? "Not connected" : "Offline"}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
            <Field
              as="div"
              label="What to do with the slides already there"
              hint={
                mode === "add"
                  ? "Shown in turn with what's there already. A screen with nothing on it just shows this."
                  : "Everything else comes off the chosen screens."
              }
            >
              <Segmented value={mode} options={MODE_OPTIONS} onChange={setMode} aria-label="Add or replace" />
            </Field>
          </>
        )}

        {mismatched.length ? (
          <Callout tone="warning">
            {allMismatched ? (
              <>
                {count > 1 ? "These are" : "This is a"} {chosen[0]?.orientation} sign{count > 1 ? "s" : ""}, but{" "}
                {mismatched.map((m) => m.screen.name).join(", ")} {mismatched.length === 1 ? "hangs" : "hang"} {mismatched[0].hangs}, so{" "}
                {count > 1 ? "they" : "it"} will be shrunk to fit with black bars around {count > 1 ? "them" : "it"}.
              </>
            ) : (
              <>
                Some signs don&apos;t match the way the screen hangs, so they will be shrunk to fit with black bars around them:{" "}
                {mismatched.map((m) => `${m.signs} of ${count} on ${m.screen.name} (${m.hangs})`).join(", ")}.
              </>
            )}
          </Callout>
        ) : null}
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Modal>
  );
}
