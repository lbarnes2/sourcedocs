"use client";

import { useCallback, useEffect, useState } from "react";
import { ImagePlus, MapPinned, SquareDashed, Star, Trash2 } from "lucide-react";
import { Callout, Disclosure, Field, PageHeader, Section, Switch, Toasts } from "@/app/components/ui";
import { useAccess } from "@/app/components/CurrentUser";
import { useLeaveGuard } from "@/app/components/useLeaveGuard";
import { ChairSettings } from "@/app/settings/ChairSettings";
import { FurnitureSettings } from "@/app/settings/FurnitureSettings";
import { ActivitySection } from "@/app/settings/ActivitySection";
import { UsersSection } from "@/app/settings/UsersSection";
import { VenueDetailSettings } from "@/app/settings/VenueDetailSettings";
import { PosterMarginsEditor, clearAreaStyle } from "@/app/settings/PosterMarginsEditor";
import { type PosterMargins, isDefaultPosterMargins, posterMarginsFor } from "@/lib/displayBackgrounds/margins";
import { readResponseError } from "@/lib/http/readError";
import { LOGO_UPLOAD_ACCEPT } from "@/lib/logos/logoUpload";
import { MAX_BUFFET_ALLERGEN_STATEMENT_CHARS } from "@/lib/validation/limits";
import type { FurnitureItem } from "@/lib/floorplans/furniture";
import type { ChairType } from "@/lib/floorplans/seating";
import type { AppSettings, MazemapSettings } from "@/types/appSettings";
import type { BuffetMenuSettings } from "@/types/buffetMenu";

type BackgroundItem = { key: string; label: string; assetUrl: string; builtin: boolean };

function SaveRow({
  dirty,
  saved,
  busy,
  onSave,
  label
}: {
  dirty: boolean;
  saved: boolean;
  busy: boolean;
  onSave: () => void;
  label: string;
}) {
  return (
    <div className="row">
      <button type="button" className="btn-primary btn-sm" onClick={onSave} disabled={busy || !saved || !dirty}>
        {busy ? "Saving…" : label}
      </button>
      <span className="text-muted text-sm">{dirty ? "Unsaved changes" : saved ? "Saved" : ""}</span>
    </div>
  );
}

export default function SettingsPage() {
  const { user, isAdmin } = useAccess();
  const [app, setApp] = useState<AppSettings | null>(null);
  const [savedApp, setSavedApp] = useState<AppSettings | null>(null);
  const [buffet, setBuffet] = useState<BuffetMenuSettings>({ allergenStatement: "", showAllergenStatement: false });
  const [savedBuffet, setSavedBuffet] = useState<BuffetMenuSettings | null>(null);
  const [backgrounds, setBackgrounds] = useState<BackgroundItem[]>([]);
  const [busy, setBusy] = useState<"contact" | "statement" | "upload" | "mazemap" | null>(null);
  const [mazemapLink, setMazemapLink] = useState("");
  const [workingKey, setWorkingKey] = useState<string | null>(null);
  const [editingMarginsKey, setEditingMarginsKey] = useState<string | null>(null);
  const [uploadWarning, setUploadWarning] = useState("");
  const [error, setError] = useState("");

  const contactDirty =
    app !== null &&
    savedApp !== null &&
    (app.contactPhone !== savedApp.contactPhone || app.contactWebsites !== savedApp.contactWebsites);
  const statementDirty =
    savedBuffet !== null &&
    (buffet.allergenStatement !== savedBuffet.allergenStatement ||
      buffet.showAllergenStatement !== savedBuffet.showAllergenStatement);

  /** Sections below that hold their own edits, by name, while they have unsaved ones. */
  const [dirtySections, setDirtySections] = useState<Record<string, boolean>>({});
  const reportDirty = useCallback(
    (section: string, value: boolean) => setDirtySections((s) => (Boolean(s[section]) === value ? s : { ...s, [section]: value })),
    []
  );
  const dirty = contactDirty || statementDirty || Object.values(dirtySections).some(Boolean);
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);
  useLeaveGuard(dirty, "You have unsaved changes. Leave this page without saving them?");

  const loadBackgrounds = useCallback(async () => {
    const res = await fetch("/api/settings/backgrounds");
    if (!res.ok) throw new Error(await readResponseError(res, "Could not load backgrounds."));
    setBackgrounds(((await res.json()) as { items: BackgroundItem[] }).items);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [appRes, buffetRes] = await Promise.all([fetch("/api/settings"), fetch("/api/buffet-menu/settings")]);
        if (!appRes.ok) throw new Error(await readResponseError(appRes, "Could not load settings."));
        if (!buffetRes.ok) throw new Error(await readResponseError(buffetRes, "Could not load the allergen statement."));
        const appData = (await appRes.json()) as AppSettings;
        const buffetData = (await buffetRes.json()) as BuffetMenuSettings;
        setApp(appData);
        setSavedApp(appData);
        setBuffet(buffetData);
        setSavedBuffet(buffetData);
        await loadBackgrounds();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not load settings.");
      }
    })();
  }, [loadBackgrounds]);

  /** Saves just these settings; everything else stays as it is on the server, whatever this page last saw. */
  async function patchAppSettings(changes: Partial<AppSettings>): Promise<AppSettings> {
    if (!savedApp) throw new Error("Settings haven't loaded yet.");
    const keys = Object.keys(changes) as Array<keyof AppSettings>;
    const pick = (from: AppSettings) => Object.fromEntries(keys.map((key) => [key, from[key]])) as Partial<AppSettings>;
    const res = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ changes, base: pick(savedApp) })
    });
    if (res.status === 409) {
      const { settings } = (await res.json()) as { settings: AppSettings };
      // Show what's stored now. Anything being edited here stays as typed, so it can be saved again on purpose.
      setSavedApp(settings);
      setApp((a) =>
        a
          ? {
              ...settings,
              contactPhone: a.contactPhone === savedApp.contactPhone ? settings.contactPhone : a.contactPhone,
              contactWebsites: a.contactWebsites === savedApp.contactWebsites ? settings.contactWebsites : a.contactWebsites
            }
          : settings
      );
      throw new Error("Not saved: this was changed in another window since you opened Settings. Check it, then save again to replace it.");
    }
    if (!res.ok) throw new Error(await readResponseError(res, "Could not save settings."));
    const saved = (await res.json()) as AppSettings;
    setSavedApp((s) => (s ? { ...s, ...pick(saved) } : saved));
    return saved;
  }

  async function saveContact() {
    if (!app || !savedApp) return;
    setBusy("contact");
    setError("");
    try {
      const { contactPhone, contactWebsites } = app;
      const saved = await patchAppSettings({ contactPhone, contactWebsites });
      // Anything typed while saving stays, as an unsaved change.
      setApp((a) =>
        a
          ? {
              ...a,
              contactPhone: a.contactPhone === contactPhone ? saved.contactPhone : a.contactPhone,
              contactWebsites: a.contactWebsites === contactWebsites ? saved.contactWebsites : a.contactWebsites
            }
          : a
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save settings.");
    } finally {
      setBusy(null);
    }
  }

  async function makeDefault(key: string) {
    if (!savedApp) return;
    setWorkingKey(key);
    setError("");
    try {
      const saved = await patchAppSettings({ defaultDisplayBackgroundKey: key });
      setApp((a) => (a ? { ...a, defaultDisplayBackgroundKey: saved.defaultDisplayBackgroundKey } : a));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not change the default.");
    } finally {
      setWorkingKey(null);
    }
  }

  async function setSignDefault(key: string | null) {
    if (!savedApp) return;
    setError("");
    try {
      const saved = await patchAppSettings({ defaultSignBackgroundKey: key });
      setApp((a) => (a ? { ...a, defaultSignBackgroundKey: saved.defaultSignBackgroundKey } : a));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not change what signs print on.");
    }
  }

  /** Throws so the editor stays open when saving fails. */
  async function saveMargins(key: string, margins: PosterMargins) {
    if (!savedApp) return;
    setError("");
    const posterMargins = { ...savedApp.posterMargins };
    /* A poster on the default band keeps no entry, so a later change to the default reaches it. */
    if (isDefaultPosterMargins(margins)) delete posterMargins[key];
    else posterMargins[key] = margins;
    try {
      const saved = await patchAppSettings({ posterMargins });
      setApp((a) => (a ? { ...a, posterMargins: saved.posterMargins } : a));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the clear area.");
      throw e;
    }
  }

  async function uploadBackground(file: File) {
    setBusy("upload");
    setError("");
    setUploadWarning("");
    try {
      const form = new FormData();
      form.set("file", file);
      const res = await fetch("/api/settings/backgrounds", { method: "POST", body: form });
      if (!res.ok) throw new Error(await readResponseError(res, "Upload failed."));
      const { warning } = (await res.json()) as { warning?: string };
      if (warning) setUploadWarning(warning);
      await loadBackgrounds();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setBusy(null);
    }
  }

  async function deleteBackground(item: BackgroundItem) {
    const isDefault = savedApp?.defaultDisplayBackgroundKey === item.key;
    const signDefault = savedApp?.defaultSignBackgroundKey === item.key;
    const message = [
      `Delete “${item.label}”?`,
      isDefault ? "It's the menu default, so the built-in water poster becomes the default again." : "",
      signDefault ? "It's what signs print on by default, so signs go back to the coloured border." : "",
      "Saved menus that chose it will use the default instead."
    ]
      .filter(Boolean)
      .join(" ");
    if (!window.confirm(message)) return;
    setWorkingKey(item.key);
    setError("");
    try {
      const res = await fetch(`/api/settings/backgrounds?key=${encodeURIComponent(item.key)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await readResponseError(res, "Delete failed."));
      const appRes = await fetch("/api/settings");
      if (appRes.ok) {
        const fresh = (await appRes.json()) as AppSettings;
        setSavedApp(fresh);
        setApp((a) =>
          a
            ? {
                ...a,
                defaultDisplayBackgroundKey: fresh.defaultDisplayBackgroundKey,
                defaultSignBackgroundKey: fresh.defaultSignBackgroundKey,
                posterMargins: fresh.posterMargins
              }
            : fresh
        );
      }
      await loadBackgrounds();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed.");
    } finally {
      setWorkingKey(null);
    }
  }

  async function connectMazemap() {
    if (!savedApp) return;
    setBusy("mazemap");
    setError("");
    try {
      const res = await fetch("/api/mazemap/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ link: mazemapLink })
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Couldn't check that link with MazeMap."));
      const mazemap = (await res.json()) as MazemapSettings;
      const saved = await patchAppSettings({ mazemap });
      setApp((a) => (a ? { ...a, mazemap: saved.mazemap } : a));
      setMazemapLink("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect MazeMap.");
    } finally {
      setBusy(null);
    }
  }

  async function disconnectMazemap() {
    if (!savedApp) return;
    if (!window.confirm("Disconnect MazeMap? Rooms already brought in stay as they are; the saved copies of its campuses are deleted.")) return;
    setBusy("mazemap");
    setError("");
    try {
      await patchAppSettings({ mazemap: null });
      setApp((a) => (a ? { ...a, mazemap: null } : a));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't disconnect MazeMap.");
    } finally {
      setBusy(null);
    }
  }

  async function saveFurniture(furniture: FurnitureItem[] | null) {
    if (!savedApp) return;
    setError("");
    try {
      const saved = await patchAppSettings({ furniture });
      setApp((a) => (a ? { ...a, furniture: saved.furniture } : a));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the furniture list.");
    }
  }

  async function saveChairs(chairs: ChairType[] | null) {
    if (!savedApp) return;
    setError("");
    try {
      const saved = await patchAppSettings({ chairs });
      setApp((a) => (a ? { ...a, chairs: saved.chairs } : a));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the chair types.");
    }
  }

  async function saveVenueDetailLabels(lists: Pick<AppSettings, "venueFieldLabels" | "roomFieldLabels">) {
    if (!savedApp) return;
    setError("");
    try {
      const saved = await patchAppSettings(lists);
      setApp((a) => (a ? { ...a, venueFieldLabels: saved.venueFieldLabels, roomFieldLabels: saved.roomFieldLabels } : a));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the venue details.");
    }
  }

  async function saveStatement() {
    setBusy("statement");
    setError("");
    try {
      const res = await fetch("/api/buffet-menu/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buffet)
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Could not save the allergen statement."));
      const data = (await res.json()) as BuffetMenuSettings;
      // Anything changed while saving stays, as an unsaved change.
      setBuffet((s) => (s === buffet ? data : s));
      setSavedBuffet(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the allergen statement.");
    } finally {
      setBusy(null);
    }
  }

  const builtin = backgrounds.find((b) => b.builtin);
  const editingMargins = backgrounds.find((b) => b.key === editingMarginsKey) ?? null;

  return (
    <main className="page">
      <PageHeader title="Settings" description="Shared settings used by every tool. Changes apply to everything printed from now on." />

      {user && !isAdmin ? (
        <Callout tone="info" className="readonly-note">
          Only admins can change these settings.
        </Callout>
      ) : null}

      {/* Locked (until the account loads, and for non-admins) so nobody edits what they can't save. */}
      <fieldset className="fieldset-plain" disabled={!isAdmin}>

      <Section
        title="Menu card contact details"
        description="Printed on the back cover of banqueting menu cards. Leave a line blank to leave it off."
      >
        <div className="stack">
          <div className="form-grid">
            <Field label="Phone number">
              <input
                value={app?.contactPhone ?? ""}
                disabled={!app}
                maxLength={100}
                onChange={(e) => setApp((a) => (a ? { ...a, contactPhone: e.target.value } : a))}
                placeholder="e.g. 0117 428 4000"
              />
            </Field>
            <Field label="Web addresses" hint="Separate several with a vertical bar ( | ).">
              <input
                value={app?.contactWebsites ?? ""}
                disabled={!app}
                maxLength={300}
                onChange={(e) => setApp((a) => (a ? { ...a, contactWebsites: e.target.value } : a))}
                placeholder="e.g. bristol.ac.uk/venues | bristol.ac.uk/catering"
              />
            </Field>
          </div>
          <SaveRow
            dirty={contactDirty}
            saved={savedApp !== null}
            busy={busy === "contact"}
            onSave={() => void saveContact()}
            label="Save contact details"
          />
        </div>
      </Section>

      <Section
        title={
          <>
            Empty Belly posters <span className="badge">{backgrounds.length}</span>
          </>
        }
        description="Full-page posters printed behind A4 buffet and bar display menus, and behind portrait A4 and A3 signs that use one. Menus use the default unless they pick another on their own page."
        actions={
          <label className={`upload-button${busy === "upload" ? " upload-button--disabled" : ""}`}>
            <input
              type="file"
              accept={LOGO_UPLOAD_ACCEPT}
              disabled={busy === "upload"}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void uploadBackground(file);
              }}
            />
            <ImagePlus size={15} aria-hidden />
            {busy === "upload" ? "Uploading…" : "Upload"}
          </label>
        }
      >
        <div className="stack">
          {uploadWarning ? (
            <Callout tone="warning" onDismiss={() => setUploadWarning("")}>
              {uploadWarning}
            </Callout>
          ) : null}
          <Field
            label="Signs print on"
            hint="The default for event signs, sign packs and general signs; each sign can choose another. Posters only suit portrait A4 and A3 signs: landscape and 16:9 display signs always have the coloured border."
          >
            <select
              value={savedApp?.defaultSignBackgroundKey ?? ""}
              disabled={!savedApp}
              onChange={(e) => void setSignDefault(e.target.value || null)}
            >
              <option value="">Coloured border</option>
              {backgrounds.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label}
                </option>
              ))}
            </select>
          </Field>
          <div className="bg-grid">
            {backgrounds.map((item) => {
              const isDefault = savedApp?.defaultDisplayBackgroundKey === item.key;
              const margins = posterMarginsFor(savedApp?.posterMargins, item.key);
              return (
                <div key={item.key} className="library-tile">
                  <span className="bg-tile-img">
                    <img src={item.assetUrl} alt="" />
                    <span className="bg-tile-band" style={clearAreaStyle(margins)} aria-hidden />
                  </span>
                  <span className="bg-tile-label" title={item.label}>
                    {item.label}
                  </span>
                  <div className="bg-tile-foot">
                    {isDefault ? (
                      <span className="badge badge--accent">
                        <Star size={12} aria-hidden /> Default
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={workingKey !== null || !savedApp}
                        onClick={() => void makeDefault(item.key)}
                        title="Make this the default for display menus"
                      >
                        Make default
                      </button>
                    )}
                    <span style={{ flex: 1 }} />
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      disabled={workingKey !== null || !savedApp}
                      onClick={() => setEditingMarginsKey(item.key)}
                      aria-label={`Adjust the clear area of ${item.label}`}
                      title={isDefaultPosterMargins(margins) ? "Adjust the clear area" : "Adjust the clear area (changed from the default)"}
                    >
                      <SquareDashed size={14} />
                    </button>
                    {item.builtin ? null : (
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm btn-danger"
                        disabled={workingKey !== null}
                        onClick={() => void deleteBackground(item)}
                        aria-label={`Delete ${item.label}`}
                        title="Delete"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="text-muted text-sm" style={{ margin: 0 }}>
            The dashed box on each preview is the poster&apos;s clear area, where menus and signs are printed. Use{" "}
            <SquareDashed size={12} aria-label="the clear area button" /> to move its edges for a poster with more or less
            room in the middle.
          </p>
          <Disclosure label="Making a new Empty Belly poster">
            <ul className="spec-list">
              <li>
                <strong>Size:</strong> A4 portrait (210 × 297 mm). Export at 2480 × 3508 px (300 dpi), or at least
                1240 × 1754 px. Other proportions get stretched to fill the page.
              </li>
              <li>
                <strong>Clear area for the menu:</strong> keep a plain white or very pale band across the middle of the
                page, from 18% to 82% of the height (about 54 mm in from the top and from the bottom). The menu is
                printed there in black, with a 12 mm margin each side. A poster with a bigger or smaller clear area
                can have its box moved after uploading.
              </li>
              <li>
                <strong>Artwork:</strong> put the decoration above and below that band. Run it right to the edges, with
                no crop marks or bleed, but keep logos and words at least 5 mm from the edges because most printers
                can&apos;t print right up to them.
              </li>
              <li>
                <strong>File:</strong> JPEG (best) or PNG, RGB colour, under 4 MB.
              </li>
              {builtin ? (
                <li>
                  For a template, start from the{" "}
                  <a className="text-link" href={builtin.assetUrl} download="water-menu-background.jpg">
                    built-in water background
                  </a>
                  .
                </li>
              ) : null}
            </ul>
          </Disclosure>
        </div>
      </Section>

      <Section
        title="Allergen statement"
        description="Small print at the foot of every allergen matrix page, for all buffet menus."
      >
        <div className="stack">
          <Switch
            checked={buffet.showAllergenStatement}
            disabled={savedBuffet === null}
            onChange={(checked) => setBuffet((s) => ({ ...s, showAllergenStatement: checked }))}
            label="Print on the allergen matrix"
          />
          <Field label="Statement" as="div">
            <textarea
              value={buffet.allergenStatement}
              disabled={savedBuffet === null}
              onChange={(e) => setBuffet((s) => ({ ...s, allergenStatement: e.target.value }))}
              maxLength={MAX_BUFFET_ALLERGEN_STATEMENT_CHARS}
              rows={4}
              aria-label="Allergen statement"
              placeholder="e.g. Please speak to a member of staff about allergens before choosing your food. Dishes are prepared in a kitchen that handles all 14 major allergens."
            />
          </Field>
          <SaveRow
            dirty={statementDirty}
            saved={savedBuffet !== null}
            busy={busy === "statement"}
            onSave={() => void saveStatement()}
            label="Save statement"
          />
        </div>
      </Section>

      <Section
        title={
          <>
            <MapPinned size={16} aria-hidden /> MazeMap
          </>
        }
        description="Bring room outlines in from your campus map. Once connected, a venue's map page can import rooms from it, already placed where they are in the building."
      >
        <div className="stack">
          {savedApp?.mazemap ? (
            <div className="stack">
              <p style={{ margin: 0 }}>
                Connected to{" "}
                {savedApp.mazemap.campuses.length === 1
                  ? savedApp.mazemap.campuses[0].name
                  : `${savedApp.mazemap.campuses.length} campuses: ${savedApp.mazemap.campuses.map((c) => c.name).join(", ")}`}
                .
              </p>
              <p className="field-hint" style={{ margin: 0, overflowWrap: "anywhere" }}>
                From {savedApp.mazemap.link}
              </p>
            </div>
          ) : null}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (mazemapLink.trim()) void connectMazemap();
            }}
          >
            <Field
              label={savedApp?.mazemap ? "Use a different link" : "MazeMap link"}
              hint="In MazeMap, open your campus and use Share to copy a link (it starts https://link.mazemap.com or https://use.mazemap.com). A campus number works too."
            >
              <input
                value={mazemapLink}
                disabled={!savedApp || busy === "mazemap"}
                maxLength={1000}
                onChange={(e) => setMazemapLink(e.target.value)}
                placeholder="https://link.mazemap.com/…"
              />
            </Field>
          </form>
          <div className="row">
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={!savedApp || busy === "mazemap" || !mazemapLink.trim()}
              onClick={() => void connectMazemap()}
            >
              {busy === "mazemap" ? "Checking…" : savedApp?.mazemap ? "Change" : "Connect"}
            </button>
            {savedApp?.mazemap ? (
              <button type="button" className="btn-sm btn-danger" disabled={busy === "mazemap"} onClick={() => void disconnectMazemap()}>
                Disconnect
              </button>
            ) : null}
          </div>
          <p className="field-hint" style={{ margin: 0 }}>
            Rooms the link shows can be brought in. Areas MazeMap keeps to signed-in users, such as residences, never
            are: this never signs in to MazeMap. Outlines are good for seeing whether furniture roughly fits, not for
            measuring: add doors and windows in each room&apos;s floor plan.
          </p>
          <p className="field-hint" style={{ margin: 0 }}>
            A copy of each campus&apos;s rooms is saved the first time it&apos;s opened, so the importer is quick after that; refresh it
            there when MazeMap changes. Disconnecting or using a different link deletes the saved copies.
          </p>
        </div>
      </Section>

      <VenueDetailSettings
        saved={savedApp ? { venueFieldLabels: savedApp.venueFieldLabels, roomFieldLabels: savedApp.roomFieldLabels } : undefined}
        onSave={saveVenueDetailLabels} onDirtyChange={reportDirty}
      />

      <FurnitureSettings saved={savedApp ? savedApp.furniture : undefined} onSave={saveFurniture} onDirtyChange={reportDirty} />

      <ChairSettings saved={savedApp ? savedApp.chairs : undefined} onSave={saveChairs} onDirtyChange={reportDirty} />
      </fieldset>

      {user && isAdmin ? <UsersSection currentUserId={user.id} onError={setError} /> : null}
      {user && isAdmin ? <ActivitySection onError={setError} /> : null}

      {editingMargins && savedApp ? (
        <PosterMarginsEditor
          label={editingMargins.label}
          assetUrl={editingMargins.assetUrl}
          initial={posterMarginsFor(savedApp.posterMargins, editingMargins.key)}
          onSave={(m) => saveMargins(editingMargins.key, m)}
          onDirtyChange={reportDirty}
          onClose={() => setEditingMarginsKey(null)}
        />
      ) : null}

      <Toasts>
        {error ? (
          <Callout tone="error" onDismiss={() => setError("")}>
            {error}
          </Callout>
        ) : null}
      </Toasts>
    </main>
  );
}
