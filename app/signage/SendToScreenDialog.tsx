"use client";

import Link from "next/link";
import { MonitorPlay } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Callout, Modal } from "@/app/components/ui";
import { renderPdfPageToPng } from "@/lib/pdf/pdfToPngExport";
import {
  fetchScreens,
  pdfPageToScreenPicture,
  screenIsPortrait,
  screenStatus,
  screenStatusBadgeClass,
  sendPictureToScreens
} from "@/lib/screens/client";
import type { PaperOrientation, SignageScreenWithStatus } from "@/types";

/** One sign in the PDF that can be sent. */
export type SendablePage = { pageNumber: number; label: string; orientation: PaperOrientation };

const LAST_SCREENS_KEY = "digitalSignage.lastScreens";

function rememberedScreens(): string[] {
  try {
    const raw = window.localStorage.getItem(LAST_SCREENS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function rememberScreens(ids: string[]) {
  try {
    window.localStorage.setItem(LAST_SCREENS_KEY, JSON.stringify(ids));
  } catch {
    // Private window or storage blocked: only the convenience is lost.
  }
}

/**
 * Send a 16:9 sign to one or more digital signage screens. The PDF is drawn as a 4K picture in the
 * browser (as PNG export does) and uploaded once; every chosen TV picks it up at its next check.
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
  const [pageNumber, setPageNumber] = useState(pages[0]?.pageNumber ?? 1);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchScreens()
      .then((list) => {
        if (cancelled) return;
        setScreens(list);
        const ids = new Set(list.map((s) => s.id));
        const last = rememberedScreens().filter((id) => ids.has(id));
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

  const page = pages.find((p) => p.pageNumber === pageNumber) ?? pages[0];
  const mismatched = useMemo(() => {
    if (!screens || !page) return [];
    const portraitSign = page.orientation === "portrait";
    return screens.filter((s) => selected.includes(s.id) && screenIsPortrait(s.rotation) !== portraitSign);
  }, [screens, selected, page]);

  async function send() {
    if (!pdf || !page || !selected.length) return;
    setSending(true);
    setError("");
    try {
      const picture = await pdfPageToScreenPicture(pdf, page.pageNumber);
      const label = pages.length > 1 ? `${title} · ${page.label}` : title;
      const updated = await sendPictureToScreens(picture, selected, label);
      rememberScreens(selected);
      setSentTo(updated.map((s) => s.name));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send to the screen.");
    } finally {
      setSending(false);
    }
  }

  function toggle(id: string, on: boolean) {
    setSelected((list) => (on ? [...list, id] : list.filter((x) => x !== id)));
  }

  if (sentTo) {
    return (
      <Modal
        title="Sent to screens"
        onClose={onClose}
        size="sm"
        footer={
          <button type="button" className="btn-primary" onClick={onClose}>
            Done
          </button>
        }
      >
        <p>
          {sentTo.join(", ")} will show the sign within about 30 seconds. See what every screen is showing in{" "}
          <Link className="text-link" href="/signage/digital">
            Digital signage
          </Link>
          .
        </p>
      </Modal>
    );
  }

  return (
    <Modal
      title="Send to screen"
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
            disabled={sending || !pdf || !selected.length}
            onClick={() => void send()}
          >
            <MonitorPlay size={16} aria-hidden />
            {sending ? "Sending…" : !pdf && !error ? "Making the sign…" : selected.length > 1 ? `Send to ${selected.length} screens` : "Send"}
          </button>
        </>
      }
    >
      <div className="stack">
        {pages.length > 1 ? (
          <div className="stack stack--sm">
            <strong>Which sign</strong>
            <div className="send-screen-pages">
              {pages.map((p) => (
                <button
                  key={p.pageNumber}
                  type="button"
                  className="send-screen-page"
                  aria-pressed={p.pageNumber === pageNumber}
                  onClick={() => setPageNumber(p.pageNumber)}
                >
                  {thumbs[p.pageNumber] ? <img src={thumbs[p.pageNumber]} alt="" /> : <span className="send-screen-page-blank" />}
                  <span>{p.label}</span>
                </button>
              ))}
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
          <div className="stack stack--sm">
            <strong>Show it on</strong>
            <ul className="send-screen-list">
              {screens.map((s) => {
                const status = screenStatus(s.lastSeenAt);
                return (
                  <li key={s.id}>
                    <label className="send-screen-row">
                      <input type="checkbox" checked={selected.includes(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} />
                      <span className="send-screen-row-text">
                        <span>{s.name}</span>
                        <span className="field-hint">{s.content ? `Now: ${s.content.title}` : "Nothing showing"}</span>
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
        )}

        {mismatched.length ? (
          <Callout tone="warning">
            This is a {page?.orientation} sign, but {mismatched.map((s) => s.name).join(", ")}{" "}
            {mismatched.length === 1 ? "hangs" : "hang"} {page?.orientation === "portrait" ? "landscape" : "portrait"}, so it will be shrunk to fit with black
            bars around it.
          </Callout>
        ) : null}
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Modal>
  );
}
