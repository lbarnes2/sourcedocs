"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { readResponseError } from "@/lib/http/readError";
import { renderPdfPageToPng } from "@/lib/pdf/pdfToPngExport";

const DEBOUNCE_MS = 450;

/** One sign the preview can show: which PDF it's in (by file suffix, "" for a single PDF) and its page there. */
export type PreviewSign = {
  /** Shown under the preview when there's more than one sign, e.g. "A3 landscape · Left". */
  label: string;
  file: string;
  pageNumber: number;
  /** Page size, so the frame keeps its shape while the picture loads. */
  width: number;
  height: number;
};

/**
 * Live preview of event signs: fetches the PDF shortly after the last edit and shows one sign at a time.
 * The sign APIs answer with one PDF, or for a pack with JSON holding one PDF per paper size.
 */
export function SignPreview({
  request,
  signs,
  waitingText
}: {
  /** The request that makes the PDF, or null while the form isn't ready (shown as `waitingText`). */
  request: { url: string; body: string } | null;
  signs: PreviewSign[];
  waitingText: string;
}) {
  const [index, setIndex] = useState(0);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  /** The PDFs for the current request, kept so turning signs doesn't call the server again. */
  const filesRef = useRef<Map<string, Blob> | null>(null);
  const imageUrlRef = useRef<string | null>(null);

  const current = signs[Math.min(index, signs.length - 1)];
  /** The sign on show when a fetch finishes, which may have changed while it was under way. */
  const currentRef = useRef(current);
  currentRef.current = current;
  const body = request?.body ?? "";
  const url = request?.url ?? "";

  const show = async (files: Map<string, Blob>, sign: PreviewSign | undefined, isCurrent: () => boolean) => {
    const blob = sign ? files.get(sign.file) : undefined;
    if (!sign || !blob) {
      if (isCurrent()) setImageUrl(null);
      return;
    }
    const rendered = await renderPdfPageToPng(blob, sign.pageNumber);
    if (!isCurrent()) return;
    const next = URL.createObjectURL(rendered.blob);
    if (imageUrlRef.current) URL.revokeObjectURL(imageUrlRef.current);
    imageUrlRef.current = next;
    setImageUrl(next);
  };

  // Fetch fresh PDFs shortly after the form stops changing.
  useEffect(() => {
    if (!body) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal: controller.signal
        });
        if (!r.ok) throw new Error(await readResponseError(r, "Preview failed."));
        const files = new Map<string, Blob>();
        if ((r.headers.get("content-type") ?? "").includes("application/json")) {
          const data = (await r.json()) as { pdfs?: Array<{ fileSuffix: string; base64: string }> };
          for (const pdf of data.pdfs ?? []) files.set(pdf.fileSuffix, base64ToPdfBlob(pdf.base64));
        } else {
          files.set("", await r.blob());
        }
        if (!isCurrent()) return;
        filesRef.current = files;
        setError("");
        await show(files, currentRef.current, isCurrent);
      } catch (e) {
        if (isCurrent()) setError(e instanceof Error ? e.message : "Preview failed.");
      } finally {
        if (isCurrent()) setLoading(false);
      }
    }, DEBOUNCE_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
    // The sign shown is read, not watched: turning signs is handled by goTo without refetching.
  }, [url, body]);

  useEffect(
    () => () => {
      if (imageUrlRef.current) URL.revokeObjectURL(imageUrlRef.current);
    },
    []
  );

  /* A different pack (or a pack with fewer signs) starts again from its first sign. */
  const signsKey = signs.map((s) => `${s.file}:${s.pageNumber}`).join(",");
  const [shownKey, setShownKey] = useState(signsKey);
  if (shownKey !== signsKey) {
    setShownKey(signsKey);
    setIndex(0);
  }

  const goTo = (next: number) => {
    const files = filesRef.current;
    if (next < 0 || next >= signs.length) return;
    setIndex(next);
    // Turning on again before this one is drawn drops it, so a slow sign can't replace a later one.
    const wanted = signs[next];
    const stillWanted = () => currentRef.current?.file === wanted.file && currentRef.current.pageNumber === wanted.pageNumber;
    if (files) void show(files, wanted, () => filesRef.current === files && stillWanted()).catch(() => undefined);
  };

  const ratio = current ? `${current.width} / ${current.height}` : "210 / 297";
  const many = signs.length > 1;

  return (
    <aside className="general-sign-preview" aria-label="Sign preview">
      <div className="general-sign-preview-frame" style={{ aspectRatio: ratio }} aria-busy={loading}>
        {request && imageUrl ? (
          <img src={imageUrl} alt={current?.label ? `Preview of ${current.label}` : "Preview of the sign"} />
        ) : (
          <p className="general-sign-preview-empty text-muted text-sm">
            {!request ? waitingText : error ? "No preview." : "Rendering…"}
          </p>
        )}
        {loading && request ? <span className="general-sign-preview-status">Updating…</span> : null}
      </div>
      {many ? (
        <div className="sign-preview-pager">
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            aria-label="Previous sign"
            disabled={index <= 0}
            onClick={() => goTo(index - 1)}
          >
            <ChevronLeft size={16} />
          </button>
          <span className="text-sm" aria-live="polite">
            <strong>
              Sign {index + 1} of {signs.length}
            </strong>
            {current?.label ? <span className="text-muted"> · {current.label}</span> : null}
          </span>
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            aria-label="Next sign"
            disabled={index >= signs.length - 1}
            onClick={() => goTo(index + 1)}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      ) : null}
      {request && error ? <p className="sign-preview-error text-sm">{error}</p> : null}
    </aside>
  );
}

function base64ToPdfBlob(base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: "application/pdf" });
}
