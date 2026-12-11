/**
 * Browser-side helpers for digital signage: the screens API, and turning a sign PDF or an image file
 * into a picture sized for a TV.
 */
import { readResponseError } from "@/lib/http/readError";
import { MAX_SCREEN_IMAGE_BYTES, SCREEN_ONLINE_WINDOW_MS, screenPath } from "@/lib/screens/code";
import type { ScreenRotation, SignageScreen, SignageScreenWithStatus } from "@/types";

export async function fetchScreens(): Promise<SignageScreenWithStatus[]> {
  const res = await fetch("/api/screens", { cache: "no-store" });
  if (!res.ok) throw new Error(await readResponseError(res, "Could not load screens."));
  return ((await res.json()) as { screens: SignageScreenWithStatus[] }).screens;
}

export async function createScreen(input: { name: string; venueId: string | null; rotation: ScreenRotation }): Promise<SignageScreenWithStatus> {
  const res = await fetch("/api/screens", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  if (!res.ok) throw new Error(await readResponseError(res, "Could not add the screen."));
  return ((await res.json()) as { screen: SignageScreenWithStatus }).screen;
}

export async function updateScreen(
  id: string,
  update: {
    name?: string;
    venueId?: string | null;
    rotation?: ScreenRotation;
    slideSeconds?: number;
    clearSlides?: true;
    removeSlideIds?: string[];
    slideOrder?: string[];
    newCode?: true;
  }
): Promise<SignageScreen> {
  const res = await fetch(`/api/screens/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update)
  });
  if (!res.ok) throw new Error(await readResponseError(res, "Could not save the screen."));
  return ((await res.json()) as { screen: SignageScreen }).screen;
}

export async function deleteScreen(id: string): Promise<void> {
  const res = await fetch(`/api/screens/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await readResponseError(res, "Could not remove the screen."));
}

export type ScreenPicture = { blob: Blob; width: number; height: number };

export type SendMode = "add" | "replace";

/** Put a picture on the given screens, as a new last slide or as the only one. Returns the screens that now show it. */
export async function sendPictureToScreens(
  picture: ScreenPicture,
  screenIds: string[],
  title: string,
  mode: SendMode
): Promise<SignageScreen[]> {
  const form = new FormData();
  form.append("file", picture.blob, picture.blob.type === "image/jpeg" ? "screen.jpg" : "screen.png");
  form.append("screenIds", JSON.stringify(screenIds));
  form.append("mode", mode);
  form.append("title", title);
  form.append("width", String(picture.width));
  form.append("height", String(picture.height));
  const res = await fetch("/api/screens/publish", { method: "POST", body: form });
  if (!res.ok) throw new Error(await readResponseError(res, "Could not send to the screen."));
  return ((await res.json()) as { screens: SignageScreen[] }).screens;
}

/** The full link a TV opens. */
export function screenUrl(code: string): string {
  return `${window.location.origin}${screenPath(code)}`;
}

export type ScreenStatus = { kind: "online" | "offline" | "never"; label: string };

export function screenStatus(lastSeenAt: string | null, now = Date.now()): ScreenStatus {
  if (!lastSeenAt) return { kind: "never", label: "Not connected yet" };
  const ago = now - Date.parse(lastSeenAt);
  if (ago <= SCREEN_ONLINE_WINDOW_MS) return { kind: "online", label: "Online" };
  return { kind: "offline", label: `Offline · last seen ${timeAgo(ago)}` };
}

export function timeAgo(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** What a screen is showing, in a few words. */
export function slidesSummary(screen: SignageScreen): string {
  const { slides } = screen;
  if (!slides.length) return "Nothing showing";
  if (slides.length === 1) return slides[0].title;
  return `${slides.length} slides, ${screen.slideSeconds} s each`;
}

/** Badge colour for a status, the same wherever screens are listed. */
export function screenStatusBadgeClass(status: ScreenStatus): string {
  return status.kind === "online" ? "badge badge--success" : status.kind === "offline" ? "badge badge--warning" : "badge";
}

/** Portrait when the TV is hung on its side. */
export function screenIsPortrait(rotation: ScreenRotation): boolean {
  return rotation !== 0;
}

/* ------------------------------------------------------------------------------------------------ */
/* Pictures                                                                                          */
/* ------------------------------------------------------------------------------------------------ */

/** Long edge of a picture for a 4K TV, and the fallback when that comes out too big to upload. */
const LONG_EDGES = [3840, 1920] as const;

function canvasToBlob(canvas: HTMLCanvasElement, type: "image/png" | "image/jpeg", quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not create the picture."))), type, quality);
  });
}

/**
 * Draw a picture at each size in turn until one fits the upload limit. Signs try PNG first (crisp
 * text); photos go straight to JPEG. A high-quality JPEG at the smaller size is the last resort.
 */
async function fitPicture(
  draw: (canvas: HTMLCanvasElement, longEdge: number) => Promise<void>,
  type: "image/png" | "image/jpeg" = "image/png"
): Promise<ScreenPicture> {
  const canvas = document.createElement("canvas");
  for (const edge of LONG_EDGES) {
    await draw(canvas, edge);
    const blob = await canvasToBlob(canvas, type, type === "image/jpeg" ? 0.92 : undefined);
    if (blob.size <= MAX_SCREEN_IMAGE_BYTES) return { blob, width: canvas.width, height: canvas.height };
  }
  const blob = await canvasToBlob(canvas, "image/jpeg", 0.9);
  if (blob.size > MAX_SCREEN_IMAGE_BYTES) throw new Error("This picture is too detailed to send to a screen.");
  return { blob, width: canvas.width, height: canvas.height };
}

/** One page of a sign PDF as a TV-sized picture. */
export async function pdfPageToScreenPicture(pdfBlob: Blob, pageNumber = 1): Promise<ScreenPicture> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.mjs", import.meta.url).toString();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await pdfBlob.arrayBuffer()) }).promise;
  try {
    const page = await pdf.getPage(Math.max(1, Math.min(pdf.numPages, pageNumber)));
    const base = page.getViewport({ scale: 1 });
    const picture = await fitPicture(async (canvas, edge) => {
      const viewport = page.getViewport({ scale: edge / Math.max(base.width, base.height) });
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas rendering is unavailable in this browser.");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport }).promise;
    });
    page.cleanup();
    return picture;
  } finally {
    await pdf.destroy();
  }
}

/** An image file (a slide, a sponsor's artwork) as a TV-sized picture; never enlarged. */
export async function imageFileToScreenPicture(file: File): Promise<ScreenPicture> {
  if (!/^image\/(png|jpeg)$/.test(file.type)) throw new Error("Choose a PNG or JPEG image.");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("That image couldn't be opened."));
      el.src = url;
    });
    const longest = Math.max(img.naturalWidth, img.naturalHeight);
    // Small enough already: send the file as it is.
    if (longest <= LONG_EDGES[0] && file.size <= MAX_SCREEN_IMAGE_BYTES) {
      return { blob: file, width: img.naturalWidth, height: img.naturalHeight };
    }
    return fitPicture(async (canvas, edge) => {
      const scale = Math.min(1, edge / longest);
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas rendering is unavailable in this browser.");
      context.drawImage(img, 0, 0, canvas.width, canvas.height);
    }, file.type === "image/jpeg" ? "image/jpeg" : "image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}
