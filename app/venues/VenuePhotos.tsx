"use client";

import { ArrowLeft, ImagePlus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { PHOTO_MAX_SIDE_PX, uploadVenuePhoto, venuePhotoUrl } from "@/lib/venues/photoFile";
import type { VenuePhoto } from "@/types";

/**
 * Photos of a venue or room: thumbnails with a caption each, in print order. New photos are shrunk in the
 * browser and uploaded straight away; they're kept with the venue when it's saved.
 */
export function VenuePhotos({
  photos,
  onChange,
  max,
  disabled,
  onError,
  compact
}: {
  photos: VenuePhoto[];
  onChange: (photos: VenuePhoto[]) => void;
  max: number;
  disabled?: boolean;
  onError: (message: string) => void;
  /** Smaller thumbnails, for a room. */
  compact?: boolean;
}) {
  const [uploading, setUploading] = useState<{ done: number; of: number } | null>(null);
  const [over, setOver] = useState(false);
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
    let next = photos;
    const failed: string[] = [];
    for (const [i, file] of take.entries()) {
      try {
        next = [...next, await uploadVenuePhoto(file)];
        onChange(next);
      } catch (err) {
        failed.push(err instanceof Error ? err.message : `Couldn't add ${file.name}.`);
      }
      setUploading({ done: i + 1, of: take.length });
    }
    setUploading(null);
    if (failed.length) onError(failed.join(" "));
  }

  const set = (id: string, patch: Partial<VenuePhoto>) => onChange(photos.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const busy = disabled || uploading != null;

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
              <a className="venue-photo-img" href={venuePhotoUrl(photo.key)} target="_blank" rel="noreferrer" title="Open full size">
                <img src={venuePhotoUrl(photo.key)} alt={photo.caption ?? ""} loading="lazy" />
              </a>
              <input
                className="venue-photo-caption"
                value={photo.caption ?? ""}
                maxLength={200}
                placeholder="Caption"
                aria-label={`Caption for photo ${i + 1}`}
                onChange={(e) => set(photo.id, { caption: e.target.value })}
              />
              <span className="venue-photo-actions">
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
              ? "Or drop images here. They print in this order on the venue summary."
              : `Or drop images here. They're shrunk to ${PHOTO_MAX_SIDE_PX} px before upload.`}
        </span>
      </div>
    </div>
  );
}
