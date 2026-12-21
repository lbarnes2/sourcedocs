"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { type ReportDirty, useReportDirty } from "./useReportDirty";
import { RotateCcw } from "lucide-react";
import { Modal } from "@/app/components/ui";
import {
  DEFAULT_POSTER_MARGINS,
  POSTER_EDGES,
  clampPosterMargins,
  isDefaultPosterMargins,
  posterMarginFromMm,
  posterMarginMm,
  type PosterEdge,
  type PosterMargins
} from "@/lib/displayBackgrounds/margins";

const EDGE_LABEL: Record<PosterEdge, string> = { top: "Top", right: "Right", bottom: "Bottom", left: "Left" };

/** How the clear area shows on a poster thumbnail or in the editor: inset from each side by its margin. */
export function clearAreaStyle(m: PosterMargins) {
  return { top: `${m.top}%`, right: `${m.right}%`, bottom: `${m.bottom}%`, left: `${m.left}%` };
}

/** Moves one edge so it sits at `percent` of the page from its own side, keeping the area valid. */
function withEdge(m: PosterMargins, edge: PosterEdge, percent: number): PosterMargins {
  const next = clampPosterMargins({ ...m, [edge]: percent });
  /* Clamping trims the opposite edge; keep that one where it was and trim the edge being moved instead. */
  const opposite: PosterEdge = edge === "top" ? "bottom" : edge === "bottom" ? "top" : edge === "left" ? "right" : "left";
  if (next[opposite] !== m[opposite]) return clampPosterMargins({ ...m, [edge]: next[opposite] + next[edge] - m[opposite] });
  return next;
}

/**
 * Sets the clear area of one Empty Belly poster: drag each edge of the box over the poster, or type how far in
 * it is. Menus and signs print inside the box.
 */
export function PosterMarginsEditor({
  label,
  assetUrl,
  initial,
  onSave,
  onDirtyChange,
  onClose
}: {
  label: string;
  assetUrl: string;
  initial: PosterMargins;
  onSave: (margins: PosterMargins) => Promise<void>;
  onDirtyChange: ReportDirty;
  onClose: () => void;
}) {
  const [margins, setMargins] = useState<PosterMargins>(initial);
  const [saving, setSaving] = useState(false);
  useReportDirty("margins", JSON.stringify(margins) !== JSON.stringify(initial), onDirtyChange);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef<PosterEdge | null>(null);

  const changed = POSTER_EDGES.some((edge) => Math.abs(margins[edge] - initial[edge]) > 0.001);

  function percentAt(edge: PosterEdge, clientX: number, clientY: number): number {
    const r = stageRef.current!.getBoundingClientRect();
    if (edge === "top") return ((clientY - r.top) / r.height) * 100;
    if (edge === "bottom") return ((r.bottom - clientY) / r.height) * 100;
    if (edge === "left") return ((clientX - r.left) / r.width) * 100;
    return ((r.right - clientX) / r.width) * 100;
  }

  function onPointerDown(edge: PosterEdge, e: PointerEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    dragging.current = edge;
  }

  function onPointerMove(edge: PosterEdge, e: PointerEvent<HTMLButtonElement>) {
    if (dragging.current !== edge) return;
    /* Whole millimetres, as the boxes below show them. */
    const mm = Math.round(posterMarginMm({ ...margins, [edge]: percentAt(edge, e.clientX, e.clientY) }, edge));
    setMargins((m) => withEdge(m, edge, posterMarginFromMm(edge, mm)));
  }

  function onHandleKey(edge: PosterEdge, e: KeyboardEvent<HTMLButtonElement>) {
    const vertical = edge === "top" || edge === "bottom";
    const keys = vertical ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    /* Arrow keys move the edge that way on the page: inwards or outwards depending on the side. */
    const towardsStart = e.key === "ArrowUp" || e.key === "ArrowLeft";
    const inwards = edge === "top" || edge === "left" ? !towardsStart : towardsStart;
    const step = e.shiftKey ? 5 : 1;
    const mm = Math.round(posterMarginMm(margins, edge)) + (inwards ? step : -step);
    setMargins((m) => withEdge(m, edge, posterMarginFromMm(edge, mm)));
  }

  async function save() {
    setSaving(true);
    try {
      await onSave(margins);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={`Clear area: ${label}`}
      onClose={onClose}
      size="lg"
      footer={
        <>
          <button
            type="button"
            className="btn-sm"
            disabled={saving || isDefaultPosterMargins(margins)}
            onClick={() => setMargins(DEFAULT_POSTER_MARGINS)}
            title="Back to 18% top and bottom, 12 mm each side"
          >
            <RotateCcw size={14} aria-hidden /> Default
          </button>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn-sm" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="button" className="btn-primary btn-sm" onClick={() => void save()} disabled={saving || !changed}>
            {saving ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="poster-margins">
        <div className="poster-margins-stage" ref={stageRef}>
          <img src={assetUrl} alt="" draggable={false} />
          <div className="poster-margins-box" style={clearAreaStyle(margins)}>
            {POSTER_EDGES.map((edge) => (
              <button
                key={edge}
                type="button"
                className={`poster-margins-handle poster-margins-handle--${edge}`}
                aria-label={`${EDGE_LABEL[edge]} edge, ${Math.round(posterMarginMm(margins, edge))} mm from the ${edge}. Use the arrow keys to move it.`}
                onPointerDown={(e) => onPointerDown(edge, e)}
                onPointerMove={(e) => onPointerMove(edge, e)}
                onPointerUp={() => (dragging.current = null)}
                onPointerCancel={() => (dragging.current = null)}
                onKeyDown={(e) => onHandleKey(edge, e)}
              >
                <span aria-hidden />
              </button>
            ))}
          </div>
        </div>
        <div className="poster-margins-side stack">
          <p className="text-muted text-sm" style={{ margin: 0 }}>
            Menus and signs are printed inside the dashed box. Drag its edges, or set how far in each one is on the A4
            poster. A3 signs scale it up.
          </p>
          <div className="poster-margins-fields">
            {POSTER_EDGES.map((edge) => (
              <label key={edge} className="field">
                <span className="field-label">{EDGE_LABEL[edge]}</span>
                <span className="input-suffix">
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={Math.round(posterMarginMm(margins, edge))}
                    onChange={(e) => {
                      const mm = Number(e.target.value);
                      if (Number.isFinite(mm)) setMargins((m) => withEdge(m, edge, posterMarginFromMm(edge, mm)));
                    }}
                  />
                  <span>mm</span>
                </span>
              </label>
            ))}
          </div>
          <p className="field-hint" style={{ margin: 0 }}>
            Text keeps a little further in than the box: about 6 mm from its top and bottom on menus.
          </p>
        </div>
      </div>
    </Modal>
  );
}
