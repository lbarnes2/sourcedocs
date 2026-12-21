"use client";

import { ArrowLeft, ImagePlus, PenLine, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { PHOTO_MAX_SIDE_PX, uploadVenuePhoto, venuePhotoUrl } from "@/lib/venues/photoFile";
import type { VenuePhoto } from "@/types";
import { AnnotationOverlay } from "./AnnotationLayer";
import { PhotoAnnotator } from "./PhotoAnnotator";

/**
 * Photos of a venue or room: thumbnails with a caption each, in print order. New photos are shrunk in the
 * browser and uploaded straight away; they're kept with the venue when it's saved. Opening one lets you
 * draw on it (`PhotoAnnotator`), which saves the venue when you're done.
 */
export function VenuePhotos({
  photos,
  onChange,
  onOpen,
  onAnnotated,
  max,
  disabled,
  onError,
  compact
}: {
  photos: VenuePhoto[];
  onChange: (photos: VenuePhoto[]) => void;
  /** A photo is about to fill the window: clear any message left over from before. */
  onOpen: () => void;
  /** A photo was marked up and Done pressed: save now. The changes have already gone through `onChange`. */
  onAnnotated: () => Promise<void>;
  max: number;
  disabled?: boolean;
  onError: (message: string) => void;
  /** Smaller thumbnails, for a room. */
  compact?: boolean;
}) {
  const [uploading, setUploading] = useState<{ done: number; of: number } | null>(null);
  const [over, setOver] = useState(false);
  const [annotatingId, setAnnotatingId] = useState<string | null>(null);
  /** As of the last change, so a photo that finishes uploading doesn't undo what was changed meanwhile. */
  const latest = useRef(photos);
  latest.current = photos;
  const picker = useRef<HTMLInputElement | null>(null);
  const room = max - photos.length;

  async function add(files: File[]) {
    const images = files.filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|heic|heif|avif)$/i.test(f.name));
    if (!images.length) {
      if (files.length) onError("Pick image files (JPEG, PNG, WebP or HEIC).");
      return;
    }
    const take = images.slice(0, Math.max(0, room));
    if (take.length < images.length) onError(`Only ${max} photos fit here, so ${images.length - take.length} weren't added.`);
    if (!take.length) return;
    setUploading({ done: 0, of: take.length });
    const failed: string[] = [];
    for (const [i, file] of take.entries()) {
      try {
        const photo = await uploadVenuePhoto(file);
        latest.current = [...latest.current, photo];
        onChange(latest.current);
      } catch (err) {
        failed.push(err instanceof Error ? err.message : `Couldn't add ${file.name}.`);
      }
      setUploading({ done: i + 1, of: take.length });
    }
    setUploading(null);
    if (failed.length) onError(failed.join(" "));
  }

  const set = (id: string, patch: Partial<VenuePhoto>) => onChange(photos.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  function open(id: string) {
    onOpen();
    setAnnotatingId(id);
  }
  const busy = disabled || uploading != null;
  const annotating = photos.find((p) => p.id === annotatingId);

  return (
    <div
      className={`venue-photos${compact ? " venue-photos--compact" : ""}${over ? " venue-photos--over" : ""}`}
      onDragOver={(e) => {
        if (busy || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(false);
        if (!busy) void add([...e.dataTransfer.files]);
      }}
    >
      {photos.length ? (
        <ul className="venue-photo-grid">
          {photos.map((photo, i) => (
            <li key={photo.id} className="venue-photo">
              <button
                type="button"
                className="venue-photo-img"
                disabled={disabled}
                title="Open to look closer or draw on it"
                aria-label={`Open photo ${i + 1} to annotate`}
                onClick={() => open(photo.id)}
              >
                <img src={venuePhotoUrl(photo.key)} alt={photo.caption ?? ""} loading="lazy" />
                <AnnotationOverlay photo={photo} />
              </button>
              <input
                className="venue-photo-caption"
                value={photo.caption ?? ""}
                maxLength={200}
                placeholder="Caption"
                aria-label={`Caption for photo ${i + 1}`}
                onChange={(e) => set(photo.id, { caption: e.target.value })}
              />
              <span className="venue-photo-actions">
                <button
                  type="button"
                  className="icon-btn icon-btn--sm"
                  title="Annotate"
                  aria-label={`Annotate photo ${i + 1}`}
                  disabled={disabled}
                  onClick={() => open(photo.id)}
                >
                  <PenLine size={13} />
                </button>
                {i > 0 ? (
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm"
                    title="Move earlier"
                    aria-label={`Move photo ${i + 1} earlier`}
                    onClick={() => onChange([...photos.slice(0, i - 1), photo, photos[i - 1], ...photos.slice(i + 1)])}
                  >
                    <ArrowLeft size={13} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="icon-btn icon-btn--sm btn-danger"
                  title="Remove photo"
                  aria-label={`Remove photo ${i + 1}`}
                  onClick={() => onChange(photos.filter((p) => p.id !== photo.id))}
                >
                  <Trash2 size={13} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="venue-photos-foot">
        <button type="button" className="btn-sm" disabled={busy || room <= 0} onClick={() => picker.current?.click()}>
          <ImagePlus size={14} aria-hidden />
          {uploading ? `Adding ${Math.min(uploading.done + 1, uploading.of)} of ${uploading.of}…` : "Add photos"}
        </button>
        <input
          ref={picker}
          type="file"
          accept="image/*,.heic,.heif"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            void add(files);
          }}
        />
        <span className="field-hint">
          {room <= 0
            ? `${max} photos is the most a ${compact ? "room" : "venue"} can have.`
            : photos.length
              ? "Or drop images here. Tap a photo to draw on it. They print small on the venue summary, so big, simple marks and a caption work best."
              : `Or drop images here. They're shrunk to ${PHOTO_MAX_SIDE_PX} px before upload.`}
        </span>
      </div>
      {annotating ? (
        <PhotoAnnotator
          key={annotating.id}
          photo={annotating}
          saving={Boolean(disabled)}
          onChange={(patch) => set(annotating.id, patch)}
          onClose={() => setAnnotatingId(null)}
          onDone={(changed) => {
            // Closed either way: if saving fails the page says so, and still has the changes.
            if (changed) void onAnnotated().finally(() => setAnnotatingId(null));
            else setAnnotatingId(null);
          }}
        />
      ) : null}
    </div>
  );
}
