import JSZip from "jszip";

export type PdfPngPage = {
  filename: string;
  blob: Blob;
};

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoking immediately can cancel the download in Safari/Firefox; give the browser time to start it.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function pdfBlobToPngPages(pdfBlob: Blob, baseName: string): Promise<PdfPngPage[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.mjs", import.meta.url).toString();
  const bytes = new Uint8Array(await pdfBlob.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;
  const pages: PdfPngPage[] = [];
  const pageDigits = String(pdf.numPages).length;

  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 2 });
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) {
        throw new Error("Canvas rendering is unavailable in this browser.");
      }

      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: context, viewport }).promise;
      const blob = await canvasToPngBlob(canvas);
      const suffix = pdf.numPages === 1 ? "" : `-page-${String(pageNumber).padStart(pageDigits, "0")}`;
      pages.push({ filename: `${baseName}${suffix}.png`, blob });
      page.cleanup();
    }
  } finally {
    await pdf.destroy();
  }

  return pages;
}

export async function downloadPdfBlobAsPngs(pdfBlob: Blob, baseName: string): Promise<void> {
  const pages = await pdfBlobToPngPages(pdfBlob, baseName);
  if (pages.length === 1) {
    downloadBlob(pages[0].blob, pages[0].filename);
    return;
  }
  const zip = await zipPngPages(pages);
  downloadBlob(zip, `${baseName}-png.zip`);
}

export async function downloadPdfBlobsAsPngZip(
  pdfs: Array<{ blob: Blob; baseName: string }>,
  zipName: string
): Promise<void> {
  const pageGroups = await Promise.all(pdfs.map((pdf) => pdfBlobToPngPages(pdf.blob, pdf.baseName)));
  const zip = await zipPngPages(pageGroups.flat());
  downloadBlob(zip, zipName.endsWith(".zip") ? zipName : `${zipName}.zip`);
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("Could not create PNG image."));
      }
    }, "image/png");
  });
}

async function zipPngPages(pages: PdfPngPage[]): Promise<Blob> {
  const zip = new JSZip();
  for (const page of pages) {
    zip.file(page.filename, page.blob);
  }
  return zip.generateAsync({ type: "blob" });
}

export interface OpenPdf {
  pageCount: number;
  /** One page as a PNG. A page number out of range gives the nearest page. */
  renderPage(pageNumber: number, scale?: number): Promise<{ blob: Blob; pageNumber: number }>;
  close(): void;
}

/** Opens a PDF for drawing several of its pages on screen without reading it again each time. Close it when done. */
export async function openPdf(pdfBlob: Blob): Promise<OpenPdf> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.mjs", import.meta.url).toString();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await pdfBlob.arrayBuffer()) }).promise;
  return {
    pageCount: pdf.numPages,
    async renderPage(pageNumber, scale = 1.5) {
      const wanted = Math.max(1, Math.min(pdf.numPages, pageNumber));
      const page = await pdf.getPage(wanted);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas rendering is unavailable in this browser.");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport }).promise;
      return { blob: await canvasToPngBlob(canvas), pageNumber: wanted };
    },
    close() {
      void pdf.destroy().catch(() => undefined);
    }
  };
}

/** Renders one page of a PDF to a PNG (for on-screen previews); also reports how many pages there are. */
export async function renderPdfPageToPng(
  pdfBlob: Blob,
  pageNumber: number,
  scale = 1.5
): Promise<{ blob: Blob; pageCount: number; pageNumber: number }> {
  const pdf = await openPdf(pdfBlob);
  try {
    return { ...(await pdf.renderPage(pageNumber, scale)), pageCount: pdf.pageCount };
  } finally {
    pdf.close();
  }
}
