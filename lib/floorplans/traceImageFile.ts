/**
 * In the browser: an image or PDF someone picked to trace a room over, as a JPEG small enough to upload
 * (the first page of a PDF), with its size in pixels.
 */
const MAX_SIDE_PX = 3000;

/** Where the browser loads a stored image to trace over. */
export function traceImageUrl(key: string): string {
  return `/api/floorplans/trace/asset?key=${encodeURIComponent(key)}`;
}

/** A length typed as "12", "12.5 m" or "12,5": metres, or null. */
export function parseMetres(text: string): number | null {
  const v = parseFloat(text.trim().replace(",", ".").replace(/\s*m$/i, ""));
  return Number.isFinite(v) && v > 0 ? v : null;
}

export type PreparedTraceImage = { blob: Blob; width: number; height: number };

export async function prepareTraceImage(file: File): Promise<PreparedTraceImage> {
  const source = /pdf$/i.test(file.type) || /\.pdf$/i.test(file.name) ? await pdfFirstPage(file) : await imageOf(file);
  const k = Math.min(1, MAX_SIDE_PX / Math.max(source.width, source.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * k));
  canvas.height = Math.max(1, Math.round(source.height * k));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't read images.");
  // White behind transparent PNGs, so the lines show over the grid.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source.draw, 0, 0, canvas.width, canvas.height);
  source.draw.close?.();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
  if (!blob) throw new Error("This image couldn't be read.");
  return { blob, width: canvas.width, height: canvas.height };
}

type Source = { draw: CanvasImageSource & { close?: () => void }; width: number; height: number };

async function imageOf(file: File): Promise<Source> {
  if (!file.type.startsWith("image/") && !/\.(png|jpe?g|gif|webp)$/i.test(file.name)) {
    throw new Error("Pick an image (PNG or JPEG) or a PDF.");
  }
  try {
    const bitmap = await createImageBitmap(file);
    return { draw: bitmap, width: bitmap.width, height: bitmap.height };
  } catch {
    throw new Error("This image couldn't be read. Try saving it as a PNG or JPEG.");
  }
}

async function pdfFirstPage(file: File): Promise<Source> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.mjs", import.meta.url).toString();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  try {
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    // Sharp enough to trace from, without going past the size limit.
    const viewport = page.getViewport({ scale: Math.min(4, MAX_SIDE_PX / Math.max(base.width, base.height)) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser can't read PDFs.");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    page.cleanup();
    return { draw: canvas, width: canvas.width, height: canvas.height };
  } finally {
    await pdf.destroy();
  }
}
