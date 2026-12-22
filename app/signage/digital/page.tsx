"use client";

import { useAccess } from "@/app/components/CurrentUser";
import { Copy, ExternalLink, GalleryHorizontal, ImageUp, KeyRound, MonitorPlay, Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Callout, Disclosure, Field, Modal, PageHeader, Section, Segmented, Toasts } from "@/app/components/ui";
import {
  createScreen,
  deleteScreen,
  fetchScreens,
  imageFileToScreenPicture,
  screenIsPortrait,
  screenStatus,
  screenStatusBadgeClass,
  screenUrl,
  sendPictureToScreens,
  slidesSummary,
  timeAgo,
  updateScreen
} from "@/lib/screens/client";
import { SCREEN_POLL_MS, screenPath } from "@/lib/screens/code";
import { fetchVenues } from "@/lib/venues/client";
import type { ScreenRotation, SignageScreenWithStatus, Venue } from "@/types";
import { SlidesEditor } from "./SlidesEditor";

const ROTATION_OPTIONS: Array<{ value: "0" | "90" | "270"; label: string; title: string }> = [
  { value: "0", label: "Landscape", title: "The TV hangs the usual way" },
  { value: "90", label: "Portrait, turn right", title: "TV on its side: turn the picture 90° clockwise" },
  { value: "270", label: "Portrait, turn left", title: "TV on its side: turn the picture 90° anticlockwise" }
];

type FormState = { id: string | null; name: string; venueId: string; rotation: ScreenRotation };

/** The screen's first slide, as the TV shows it, with how many more follow. */
function ScreenThumb({ screen }: { screen: SignageScreenWithStatus }) {
  const first = screen.slides[0];
  const key = first?.imageKey;
  const portrait = screenIsPortrait(screen.rotation);
  return (
    <div className={`screen-thumb${portrait ? " screen-thumb--portrait" : ""}`}>
      {/* The TV's own shape (on its side for portrait), with the picture fitted as the TV shows it. */}
      <div className="screen-thumb-tv">
        {key ? (
          <img src={`/api/screens/image?key=${encodeURIComponent(key)}`} alt={first?.title ?? ""} />
        ) : (
          <span className="screen-thumb-empty">Nothing showing</span>
        )}
      </div>
      {screen.slides.length > 1 ? <span className="badge screen-thumb-count">{screen.slides.length} slides</span> : null}
    </div>
  );
}

/** Signage › Digital signage: the TVs, their links, and what each one is showing. */
export default function DigitalSignagePage() {
  const { canEdit } = useAccess();
  const [screens, setScreens] = useState<SignageScreenWithStatus[] | null>(null);
  const [venues, setVenues] = useState<Venue[]>([]);
  const [venuesLoaded, setVenuesLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: "delete" | "newCode"; screen: SignageScreenWithStatus } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [editingId, setEditingId] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const uploadFor = useRef<string | null>(null);

  const reload = useCallback(async (quiet = false) => {
    try {
      setScreens(await fetchScreens());
      setNow(Date.now());
    } catch (e) {
      if (!quiet) setError(e instanceof Error ? e.message : "Could not load screens.");
    }
  }, []);

  useEffect(() => {
    void reload();
    fetchVenues()
      .then((list) => {
        setVenues(list);
        setVenuesLoaded(true);
      })
      .catch(() => setVenues([]));
    // Keep online/offline current while the page is open.
    const timer = window.setInterval(() => void reload(true), SCREEN_POLL_MS);
    return () => window.clearInterval(timer);
  }, [reload]);

  const groups = useMemo(() => {
    if (!screens) return [];
    const venueName = new Map(venues.map((v) => [v.id, v.name]));
    const byVenue = new Map<string, SignageScreenWithStatus[]>();
    for (const s of screens) {
      const key = s.venueId && venueName.has(s.venueId) ? s.venueId : "";
      byVenue.set(key, [...(byVenue.get(key) ?? []), s]);
    }
    return [...byVenue.entries()]
      .map(([id, list]) => ({
        id,
        name: id ? venueName.get(id) ?? "" : byVenue.size > 1 ? "Other screens" : "",
        screens: list.sort((a, b) => a.name.localeCompare(b.name))
      }))
      .sort((a, b) => (!a.id ? 1 : !b.id ? -1 : a.name.localeCompare(b.name)));
  }, [screens, venues]);

  async function run(id: string, work: () => Promise<void>) {
    setBusyId(id);
    setError("");
    try {
      await work();
      await reload(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusyId(null);
    }
  }

  async function saveForm() {
    if (!form || !form.name.trim() || formBusy) return;
    setFormBusy(true);
    setError("");
    try {
      const fields = { name: form.name.trim(), rotation: form.rotation };
      const venueId = form.venueId || null;
      // Without the venue list there was no venue to choose, so leave the screen's own alone.
      if (form.id) await updateScreen(form.id, venuesLoaded ? { ...fields, venueId } : fields);
      else await createScreen({ ...fields, venueId });
      setForm(null);
      await reload(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the screen.");
    } finally {
      setFormBusy(false);
    }
  }

  async function copyLink(screen: SignageScreenWithStatus) {
    try {
      await navigator.clipboard.writeText(screenUrl(screen.code));
      setNotice(`Copied the link for ${screen.name}.`);
    } catch {
      setError("Couldn't copy: select the link and copy it instead.");
    }
  }

  function chooseImage(screen: SignageScreenWithStatus) {
    uploadFor.current = screen.id;
    fileInput.current?.click();
  }

  async function onImageChosen(file: File | undefined) {
    const id = uploadFor.current;
    uploadFor.current = null;
    if (!file || !id) return;
    await run(id, async () => {
      const picture = await imageFileToScreenPicture(file);
      await sendPictureToScreens(picture, [id], `Image: ${file.name}`, "add");
    });
  }

  async function confirmAction() {
    if (!confirm) return;
    const { kind, screen } = confirm;
    setConfirm(null);
    await run(screen.id, async () => {
      if (kind === "delete") await deleteScreen(screen.id);
      else {
        await updateScreen(screen.id, { newCode: true });
        setNotice(`${screen.name} has a new link. Open it on the TV.`);
      }
    });
  }

  const newScreenButton = !canEdit ? null : (
    <button
      type="button"
      className="btn-primary"
      onClick={() => setForm({ id: null, name: "", venueId: venues.length === 1 ? venues[0].id : "", rotation: 0 })}
    >
      <Plus size={15} aria-hidden /> New screen
    </button>
  );

  return (
    <main className="page page--wide">
      <PageHeader
        title="Digital signage"
        description="Show signs on TVs. Each screen has its own link: open it once in the TV's browser, then change what it shows from here or from the sign tools."
        actions={screens?.length ? newScreenButton : undefined}
      />

      <div className="stack">
        <Disclosure label="Setting up a TV">
          <ul className="screen-help">
            <li>Open the screen&apos;s link in the TV&apos;s web browser, or on a streaming stick or small PC plugged into it. Press OK or click to go full screen.</li>
            <li>Turn off the TV&apos;s screensaver and sleep timer. A streaming stick running a kiosk browser is usually more reliable than a TV&apos;s own browser.</li>
            <li>The TV checks for changes every 30 seconds, so a sign you add shows up within about half a minute. You never need to touch the TV again.</li>
            <li>A screen with several slides shows each in turn. Use <strong>Slides</strong> to change the order, take slides off or set how long each stays up.</li>
            <li>Anyone with a screen&apos;s link can see what it shows. Use <strong>New link</strong> to turn an old link off.</li>
          </ul>
        </Disclosure>

        {screens == null ? (
          <p className="text-muted">Loading…</p>
        ) : screens.length === 0 ? (
          <Section>
            <div className="empty-state">
              <span className="empty-state-icon">
                <MonitorPlay size={20} aria-hidden />
              </span>
              <div>
                <strong>No screens yet</strong>
                <div>Add a screen for each TV, then use Add to screen on any sign in Signage.</div>
              </div>
              {newScreenButton}
            </div>
          </Section>
        ) : (
          groups.map((group) => (
            <section key={group.id || "none"} className="stack stack--sm">
              {group.name ? <h2 className="screen-group-title">{group.name}</h2> : null}
              <ul className="screen-grid">
                {group.screens.map((screen) => {
                  const status = screenStatus(screen.lastSeenAt, now);
                  const busy = busyId === screen.id;
                  return (
                    <li key={screen.id} className="screen-card" aria-busy={busy}>
                      <ScreenThumb screen={screen} />
                      <div className="screen-card-body">
                        <div className="row row--between">
                          <strong className="screen-card-name">{screen.name}</strong>
                          <span className={screenStatusBadgeClass(status)}>{status.label}</span>
                        </div>
                        <span className="field-hint">
                          {screen.slides.length === 0
                            ? "Showing its name while it waits for a sign"
                            : screen.slides.length === 1
                              ? `${screen.slides[0].title} · added ${timeAgo(now - Date.parse(screen.slides[0].publishedAt))}`
                              : slidesSummary(screen)}
                          {screenIsPortrait(screen.rotation) ? " · portrait" : ""}
                        </span>
                        <div className="screen-link">
                          <code className="mono" title="This screen's link">
                            {screenPath(screen.code)}
                          </code>
                          <button type="button" className="icon-btn icon-btn--sm" title="Copy link" aria-label={`Copy the link for ${screen.name}`} onClick={() => void copyLink(screen)}>
                            <Copy size={14} aria-hidden />
                          </button>
                          <a
                            className="icon-btn icon-btn--sm"
                            href={screenPath(screen.code)}
                            target="_blank"
                            rel="noreferrer"
                            title="Open the screen in a new tab"
                            aria-label={`Open ${screen.name} in a new tab`}
                          >
                            <ExternalLink size={14} aria-hidden />
                          </a>
                        </div>
                        {canEdit ? (
                        <div className="screen-card-actions">
                          <button type="button" className="btn-sm" disabled={busy} onClick={() => setEditingId(screen.id)}>
                            <GalleryHorizontal size={14} aria-hidden /> Slides{screen.slides.length ? ` (${screen.slides.length})` : ""}
                          </button>
                          <button
                            type="button"
                            className="btn-sm btn-ghost"
                            disabled={busy}
                            title="Add a PNG or JPEG as the last slide"
                            onClick={() => chooseImage(screen)}
                          >
                            <ImageUp size={14} aria-hidden /> Add image
                          </button>
                          <span className="screen-card-spacer" />
                          <button
                            type="button"
                            className="icon-btn icon-btn--sm"
                            title="Edit"
                            aria-label={`Edit ${screen.name}`}
                            disabled={busy}
                            onClick={() =>
                              setForm({
                                id: screen.id,
                                name: screen.name,
                                // A venue that's since been deleted shows (and saves) as "No venue", matching its group.
                                venueId: screen.venueId && venues.some((v) => v.id === screen.venueId) ? screen.venueId : "",
                                rotation: screen.rotation
                              })
                            }
                          >
                            <Pencil size={14} aria-hidden />
                          </button>
                          <button
                            type="button"
                            className="icon-btn icon-btn--sm"
                            title="New link"
                            aria-label={`Give ${screen.name} a new link`}
                            disabled={busy}
                            onClick={() => setConfirm({ kind: "newCode", screen })}
                          >
                            <KeyRound size={14} aria-hidden />
                          </button>
                          <button
                            type="button"
                            className="icon-btn icon-btn--sm btn-danger"
                            title="Remove"
                            aria-label={`Remove ${screen.name}`}
                            disabled={busy}
                            onClick={() => setConfirm({ kind: "delete", screen })}
                          >
                            <Trash2 size={14} aria-hidden />
                          </button>
                        </div>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>

      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          void onImageChosen(file);
        }}
      />

      {editingId && screens?.some((s) => s.id === editingId) ? (
        <SlidesEditor
          screen={screens.find((s) => s.id === editingId)!}
          onAddImage={() => {
            uploadFor.current = editingId;
            fileInput.current?.click();
          }}
          onSaved={() => reload(true)}
          onError={setError}
          onClose={() => setEditingId(null)}
        />
      ) : null}

      {form ? (
        <Modal
          title={form.id ? "Edit screen" : "New screen"}
          onClose={() => setForm(null)}
          size="sm"
          footer={
            <>
              <button type="button" className="btn-ghost" onClick={() => setForm(null)}>
                Cancel
              </button>
              <button type="button" className="btn-primary" disabled={formBusy || !form.name.trim()} onClick={() => void saveForm()}>
                {formBusy ? "Saving…" : form.id ? "Save" : "Add screen"}
              </button>
            </>
          }
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void saveForm();
            }}
          >
            <Field label="Name" hint="What you'll call it when adding signs, e.g. Foyer TV or Bar screen.">
              <input
                type="text"
                value={form.name}
                maxLength={80}
                autoFocus
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field
              label="Venue"
              hint={venuesLoaded ? "Optional: groups screens by where they are." : "The venue list hasn't loaded, so this can't be changed right now."}
            >
              <select value={form.venueId} disabled={!venuesLoaded} onChange={(e) => setForm({ ...form, venueId: e.target.value })}>
                <option value="">{venuesLoaded ? "No venue" : "Venues not loaded"}</option>
                {venues.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              as="div"
              label="How the TV hangs"
              hint="Most TVs still draw landscape when hung on their side, so the picture is turned to match. If it comes out upside down, pick the other direction."
            >
              <Segmented
                value={String(form.rotation) as "0" | "90" | "270"}
                options={ROTATION_OPTIONS}
                onChange={(v) => setForm({ ...form, rotation: Number(v) as ScreenRotation })}
                aria-label="How the TV hangs"
              />
            </Field>
          </form>
        </Modal>
      ) : null}

      {confirm ? (
        <Modal
          title={confirm.kind === "delete" ? `Remove ${confirm.screen.name}?` : `New link for ${confirm.screen.name}?`}
          onClose={() => setConfirm(null)}
          size="sm"
          footer={
            <>
              <button type="button" className="btn-ghost" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button type="button" className={confirm.kind === "delete" ? "btn-danger" : "btn-primary"} onClick={() => void confirmAction()}>
                {confirm.kind === "delete" ? "Remove screen" : "Make a new link"}
              </button>
            </>
          }
        >
          <p>
            {confirm.kind === "delete"
              ? "Its link stops working straight away, and the TV shows a message instead of its slides."
              : "The current link stops working straight away. You'll need to open the new link on the TV."}
          </p>
        </Modal>
      ) : null}

      <Toasts>
        {error ? (
          <Callout tone="error" onDismiss={() => setError("")}>
            {error}
          </Callout>
        ) : null}
        {notice ? (
          <Callout tone="info" onDismiss={() => setNotice("")}>
            {notice}
          </Callout>
        ) : null}
      </Toasts>
    </main>
  );
}
