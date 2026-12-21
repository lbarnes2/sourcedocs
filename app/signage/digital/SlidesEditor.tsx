"use client";

import { DndContext, type DragEndEvent, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, ImageUp, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Field, Modal } from "@/app/components/ui";
import { timeAgo, updateScreen } from "@/lib/screens/client";
import { slideIndexAt } from "@/lib/screens/code";
import { MAX_SLIDE_SECONDS, MAX_SLIDES_PER_SCREEN, MIN_SLIDE_SECONDS } from "@/lib/validation/screenSchemas";
import type { ScreenSlide, SignageScreenWithStatus } from "@/types";

function SlideCard({
  slide,
  index,
  onNow,
  showOnNow,
  disabled,
  onRemove
}: {
  slide: ScreenSlide;
  index: number;
  onNow: boolean;
  showOnNow: boolean;
  disabled: boolean;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: slide.id, disabled });
  const style = { transform: CSS.Translate.toString(transform), transition, zIndex: isDragging ? 2 : undefined };
  return (
    <li ref={setNodeRef} style={style} className={`slide-card${isDragging ? " slide-card--dragging" : ""}`}>
      <div className="slide-card-thumb">
        <img src={`/api/screens/image?key=${encodeURIComponent(slide.imageKey)}`} alt="" />
        <span className="slide-card-number">{index + 1}</span>
        {showOnNow && onNow ? <span className="badge badge--success slide-card-now">On now</span> : null}
      </div>
      <div className="slide-card-body">
        <button
          type="button"
          className="drag-handle"
          aria-label={`Drag to move slide ${index + 1}, ${slide.title}`}
          disabled={disabled}
          {...attributes}
          {...listeners}
        >
          <GripVertical size={14} aria-hidden />
        </button>
        <span className="slide-card-text">
          <span className="slide-card-title" title={slide.title}>
            {slide.title}
          </span>
          <span className="field-hint">Added {timeAgo(Date.now() - Date.parse(slide.publishedAt))}</span>
        </span>
        <button
          type="button"
          className="icon-btn icon-btn--sm btn-danger"
          title="Remove this slide"
          aria-label={`Remove slide ${index + 1}, ${slide.title}`}
          disabled={disabled}
          onClick={onRemove}
        >
          <Trash2 size={14} aria-hidden />
        </button>
      </div>
    </li>
  );
}

/**
 * A screen's slide show: drag slides into order, take any off, and set how long each one stays up.
 * Every change is saved straight away; the TV picks it up at its next check.
 */
export function SlidesEditor({
  screen,
  onAddImage,
  onSaved,
  onError,
  onClose
}: {
  screen: SignageScreenWithStatus;
  onAddImage: () => void;
  /** After a change is saved (or fails), so the page reloads the screen. */
  onSaved: () => Promise<void>;
  onError: (message: string) => void;
  onClose: () => void;
}) {
  const [order, setOrder] = useState(screen.slides);
  const [seconds, setSeconds] = useState(String(screen.slideSeconds));
  const [secondsError, setSecondsError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // Follow the saved slides (after a save, an added image, or a change from elsewhere).
  const savedKey = screen.slides.map((s) => s.id).join(",");
  useEffect(() => setOrder(screen.slides), [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setSeconds(String(screen.slideSeconds)), [screen.slideSeconds]);

  // Which slide the TV is on, kept current while the dialog is open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  async function save(update: Parameters<typeof updateScreen>[1]) {
    setBusy(true);
    try {
      await updateScreen(screen.id, update);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not save the slides.");
      setOrder(screen.slides);
      if (update.slideSeconds !== undefined) {
        // The TV is still on the saved time, so the box mustn't say otherwise.
        setSeconds(String(screen.slideSeconds));
        setSecondsError(`Not saved: slides still change every ${screen.slideSeconds} seconds.`);
      }
    } finally {
      await onSaved();
      setBusy(false);
    }
  }

  function reorder(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = order.findIndex((s) => s.id === active.id);
    const to = order.findIndex((s) => s.id === over.id);
    if (from < 0 || to < 0) return;
    const next = arrayMove(order, from, to);
    setOrder(next);
    void save({ slideOrder: next.map((s) => s.id) });
  }

  function remove(slide: ScreenSlide) {
    setOrder((list) => list.filter((s) => s.id !== slide.id));
    void save({ removeSlideIds: [slide.id] });
  }

  function commitSeconds() {
    const value = Math.round(Number(seconds));
    if (!Number.isFinite(value) || value < MIN_SLIDE_SECONDS || value > MAX_SLIDE_SECONDS) {
      setSecondsError(`Each slide can stay up for ${MIN_SLIDE_SECONDS} to ${MAX_SLIDE_SECONDS} seconds.`);
      setSeconds(String(screen.slideSeconds));
      return;
    }
    setSecondsError("");
    // Fractions are rounded; show what's saved.
    setSeconds(String(value));
    if (value !== screen.slideSeconds) void save({ slideSeconds: value });
  }

  const showing = slideIndexAt(now, order.length, screen.slideSeconds * 1000);
  const full = order.length >= MAX_SLIDES_PER_SCREEN;

  return (
    <Modal
      title={`${screen.name}: slides`}
      onClose={onClose}
      size="xl"
      footer={
        <>
          {order.length ? (
            confirmClear ? (
              <button
                type="button"
                className="btn-danger"
                disabled={busy}
                onClick={() => {
                  setConfirmClear(false);
                  setOrder([]);
                  void save({ clearSlides: true });
                }}
              >
                Remove all {order.length} slides
              </button>
            ) : (
              <button type="button" className="btn-ghost btn-danger" disabled={busy} onClick={() => setConfirmClear(true)}>
                Remove all…
              </button>
            )
          ) : null}
          <span className="screen-card-spacer" />
          <button type="button" className="btn-primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="slides-toolbar">
          <Field
            label="Seconds per slide"
            hint={secondsError ? <span role="alert">{secondsError}</span> : order.length > 1 ? "Every TV showing these slides changes at the same moment." : "Used once there's more than one slide."}
          >
            <input
              type="number"
              className="slides-seconds"
              min={MIN_SLIDE_SECONDS}
              max={MAX_SLIDE_SECONDS}
              value={seconds}
              aria-invalid={secondsError ? true : undefined}
              onChange={(e) => setSeconds(e.target.value)}
              onBlur={commitSeconds}
              onKeyDown={(e) => {
                // Leaving the box saves it; saving here as well would do it twice.
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
          </Field>
          <button
            type="button"
            disabled={busy || full}
            title={full ? `A screen can have up to ${MAX_SLIDES_PER_SCREEN} slides.` : "Add a PNG or JPEG as the last slide"}
            onClick={onAddImage}
          >
            <ImageUp size={15} aria-hidden /> Add image
          </button>
        </div>

        {order.length === 0 ? (
          <p className="text-muted">
            No slides yet. Use <strong>Add to screen</strong> on any sign in Signage, or add an image here.
          </p>
        ) : (
          <>
            {order.length > 1 ? <p className="field-hint">Drag slides into the order they should play in.</p> : null}
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={reorder}>
              <SortableContext items={order.map((s) => s.id)} strategy={rectSortingStrategy}>
                <ol className="slide-grid" aria-busy={busy}>
                  {order.map((slide, index) => (
                    <SlideCard
                      key={slide.id}
                      slide={slide}
                      index={index}
                      onNow={index === showing}
                      showOnNow={order.length > 1}
                      disabled={busy}
                      onRemove={() => remove(slide)}
                    />
                  ))}
                </ol>
              </SortableContext>
            </DndContext>
          </>
        )}
      </div>
    </Modal>
  );
}
