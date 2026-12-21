/**
 * In the browser: a photo someone picked for a venue or room, shrunk to a JPEG that prints sharply on
 * the venue summary (photos print at most about half an A4 page wide) without bloating storage or PDFs.
 */
import { readResponseError } from "@/lib/http/readError";
import type { VenuePhoto } from "@/types";

/** Longest side. About 330 dpi across half an A4 page; a typical photo comes out at 150–300 KB. */
export const PHOTO_MAX_SIDE_PX = 1280;
const JPEG_QUALITY = 0.8;

/** Most photos you can add to a venue, or one room. Merging can leave one with more, which still saves. */
export const MAX_VENUE_PHOTOS = 24;
export const MAX_ROOM_PHOTOS = 12;

export function venuePhotoUrl(key: string): string {
  return `/api/venue-photos/asset?key=${encodeURIComponent(key)}`;
}

type Shrunk = { blob: Blob; width: number; height: number };

export async function shrinkPhoto(file: File): Promise<Shrunk> {
  if (!file.type.startsWith("image/") && !/\.(png|jpe?g|gif|webp|heic|heif|avif)$/i.test(file.name)) {
    throw new Error(`${file.name} isn't an image.`);
  }
  let bitmap: ImageBitmap;
  try {
    // Turned the way the camera held it (EXIF orientation), as phones expect.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error(
      /\.(heic|heif)$/i.test(file.name)
        ? `${file.name} is a HEIC photo, which this browser can't read. Export it as a JPEG first (or upload it from Safari).`
        : `${file.name} couldn't be read. Try saving it as a JPEG or PNG.`
    );
  }
  try {
    const k = Math.min(1, PHOTO_MAX_SIDE_PX / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * k));
    canvas.height = Math.max(1, Math.round(bitmap.height * k));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser can't read images.");
    // White behind transparent PNGs.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    if (!blob) throw new Error(`${file.name} couldn't be read.`);
    return { blob, width: canvas.width, height: canvas.height };
  } finally {
    bitmap.close();
  }
}

/** Shrink and upload a photo. It's kept with the venue or room when the venue is saved. */
export async function uploadVenuePhoto(file: File): Promise<VenuePhoto> {
  const { blob, width, height } = await shrinkPhoto(file);
  const form = new FormData();
  form.append("file", blob, "photo.jpg");
  const res = await fetch("/api/venue-photos", { method: "POST", body: form });
  if (!res.ok) throw new Error(await readResponseError(res, `Couldn't upload ${file.name}.`));
  const { key } = (await res.json()) as { key: string };
  // The file's name (without extension) is a better starting caption than nothing, unless it's a camera's.
  const base = file.name.replace(/\.[^.]+$/, "").trim();
  const cameraName = /^(img|dsc|dscn|pxl|photo|image|screenshot)[\s_-]?\d|^\d{6,}|^[a-f0-9-]{20,}$/i.test(base);
  return { id: crypto.randomUUID(), key, width, height, ...(base && !cameraName ? { caption: base.slice(0, 200) } : {}) };
}
