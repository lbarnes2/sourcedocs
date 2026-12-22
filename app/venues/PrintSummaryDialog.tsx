"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { Callout, Modal, Switch } from "@/app/components/ui";
import { downloadName } from "@/lib/fileNames";
import { readResponseError } from "@/lib/http/readError";
import type { Venue } from "@/types";

/**
 * Print a venue summary: pick the rooms, then download an A4 PDF of the venue's details and those rooms,
 * for a duty manager. Unsaved changes are saved first (`beforePrint`), so the print-out matches the page.
 */
/** A room as the page shows it, unsaved changes included. */
export type SummaryRoom = { id: string; name: string; hasPlan: boolean; photos: number; /** On a floor of the venue map. */ onMap: boolean };

export function PrintSummaryDialog({
  venue,
  rooms,
  venuePhotos,
  dirty,
  beforePrint,
  onClose
}: {
  venue: Venue;
  rooms: SummaryRoom[];
  venuePhotos: number;
  dirty: boolean;
  /** Saves unsaved changes; returns the saved venue, or null if saving failed (nothing is printed). */
  beforePrint: () => Promise<Venue | null>;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(rooms.map((r) => r.id)));
  const [photos, setPhotos] = useState(true);
  const [plans, setPlans] = useState(true);
  const [map, setMap] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const hasPhotos = venuePhotos > 0 || rooms.some((r) => picked.has(r.id) && r.photos > 0);
  const hasPlans = rooms.some((r) => picked.has(r.id) && r.hasPlan);
  const hasMap = rooms.some((r) => picked.has(r.id) && r.onMap);
  const all = rooms.length > 0 && rooms.every((r) => picked.has(r.id));

  function toggle(id: string, on: boolean) {
    setPicked((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function download() {
    setBusy(true);
    setError("");
    try {
      const saved = dirty ? await beforePrint() : venue;
      if (!saved) return;
      // Rooms in the venue's order; any removed while saving are left out.
      const roomIds = saved.rooms.filter((r) => picked.has(r.id)).map((r) => r.id);
      const res = await fetch(`/api/venues/${encodeURIComponent(saved.id)}/summary`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomIds, photos, plans, map })
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Couldn't make the venue summary."));
      const blob = await res.blob();
      const url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${downloadName(saved.name, "Venue")} - venue summary.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't make the venue summary.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Print venue summary"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void download()}>
            <Download size={15} aria-hidden /> {busy ? "Making PDF…" : dirty ? "Save and download PDF" : "Download PDF"}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="field-hint" style={{ margin: 0 }}>
          An A4 PDF of the venue&apos;s details, contacts, notes, map and photos, then a section for each room you pick: its details,
          notes, floor plan and photos. Rooms with little recorded are printed three to a row.
        </p>
        {rooms.length ? (
          <fieldset className="summary-rooms">
            <legend className="field-label">Rooms</legend>
            <label className="check-row summary-rooms-all">
              <input type="checkbox" checked={all} onChange={(e) => setPicked(e.target.checked ? new Set(rooms.map((r) => r.id)) : new Set())} />
              <strong>All rooms</strong>
              <span className="text-muted">
                ({rooms.filter((r) => picked.has(r.id)).length} of {rooms.length})
              </span>
            </label>
            <div className="summary-rooms-list">
              {rooms.map((r) => (
                <label key={r.id} className="check-row">
                  <input type="checkbox" checked={picked.has(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} />
                  {r.name.trim() || <span className="text-muted">Unnamed room</span>}
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className="text-muted" style={{ margin: 0 }}>
            This venue has no rooms yet: the summary has the venue&apos;s own details.
          </p>
        )}
        <Switch
          checked={plans && hasPlans}
          onChange={setPlans}
          label="Floor plans"
          hint={hasPlans ? "Each room's plan beside its details." : "None of the rooms picked has a floor plan."}
          disabled={!hasPlans}
        />
        <Switch
          checked={map && hasMap}
          onChange={setMap}
          label="Venue map"
          hint={
            hasMap
              ? "Each floor the rooms you picked are on, with every room on it, so you can see where they are."
              : "None of the rooms picked is on the venue map. Place them on it from Venue map under Rooms."
          }
          disabled={!hasMap}
        />
        <Switch
          checked={photos && hasPhotos}
          onChange={setPhotos}
          label="Photos"
          hint={hasPhotos ? "The venue's photos, and each room's under its details." : "No photos yet. Add them under Photos and in each room."}
          disabled={!hasPhotos}
        />
        {dirty ? (
          <p className="field-hint" style={{ margin: 0 }}>
            Your changes to this venue are saved first, so the print-out matches what you see.
          </p>
        ) : null}
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Modal>
  );
}
