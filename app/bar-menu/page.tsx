"use client";

import { useAccess } from "@/app/components/CurrentUser";
import type { SavedBy } from "@/types/auth";
import { savedLabel } from "@/lib/format/savedLabel";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FilePlus, FolderOpen, Package, Save, Search, Trash2 } from "lucide-react";
import { LogoPicker } from "@/app/components/LogoPicker";
import { Callout, Field, Modal, PageHeader, Section, Toasts } from "@/app/components/ui";
import {
  barMenuChanges,
  buildPrintableBarMenu,
  emptyBarBank,
  formatPence,
  selectedProducts,
  snapshotBarMenu,
  unpricedProducts
} from "@/lib/barMenu/menu";
import { fileSlug } from "@/lib/fileNames";
import { readResponseError } from "@/lib/http/readError";
import { downloadBlob, renderPdfPageToPng } from "@/lib/pdf/pdfToPngExport";
import { MAX_BAR_FOOTER_NOTE_CHARS, MAX_BAR_HEADING_CHARS, MAX_BAR_SAVED_NAME_CHARS } from "@/lib/validation/limits";
import type { AppSettings } from "@/types/appSettings";
import type { BarMenuSavedFile, BarMenuSelection, BarProductBank, PrintableBarMenu } from "@/types/barMenu";
import { useLeaveGuard } from "@/app/components/useLeaveGuard";
import { EventBar } from "@/app/events/EventBar";
import { useEventLink } from "@/app/events/useEventLink";

type BackgroundItem = { key: string; label: string; assetUrl: string };
type SavedListItem = { id: string; name: string; savedAt: string; savedBy?: SavedBy; tierName: string };

const UNTITLED = "Untitled bar menu";
const PREVIEW_DEBOUNCE_MS = 600;

function emptySelection(tierId = ""): BarMenuSelection {
  return { tierId, productIds: [], hiddenPortions: {}, heading: "", footerNote: "", displayBackgroundKey: null };
}

function readWarnings(response: Response): string[] {
  try {
    const parsed = JSON.parse(decodeURIComponent(response.headers.get("X-Generation-Warnings") ?? "[]")) as unknown;
    return Array.isArray(parsed) ? parsed.filter((w): w is string => typeof w === "string") : [];
  } catch {
    return [];
  }
}

/** Same request for the preview and the download, so what's previewed is what prints. */
function generateBody(menu: PrintableBarMenu, selection: BarMenuSelection): string {
  return JSON.stringify({ menu, displayBackgroundKey: selection.displayBackgroundKey });
}

/** Live A4 preview, re-rendered shortly after the last change. */
function BarMenuPreview({ body, hasItems }: { body: string; hasItems: boolean }) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [fontSize, setFontSize] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    if (!hasItems) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch("/api/bar-menu/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal: controller.signal
        });
        if (!res.ok) throw new Error(await readResponseError(res, "Preview failed."));
        const blob = await res.blob();
        const rendered = await renderPdfPageToPng(blob, 1);
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(rendered.blob);
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = url;
        setImageUrl(url);
        setWarnings(readWarnings(res));
        setFontSize(res.headers.get("X-Bar-Menu-Font-Size") ?? "");
        setError("");
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Preview failed.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [body, hasItems]);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    []
  );

  return (
    <section className="card preview-panel" aria-label="Preview">
      <div className="preview-head">
        <h2 className="card-title">
          <span className="card-title-text">Preview</span>
        </h2>
        {hasItems && fontSize && !error ? <span className="text-muted text-sm">One A4 page · text {fontSize}pt</span> : null}
      </div>
      <div className={`preview-stage${loading ? " preview-stage--loading" : ""}`}>
        {!hasItems ? (
          <p className="text-muted text-sm">Tick some products to see the menu.</p>
        ) : imageUrl && !error ? (
          <img src={imageUrl} alt="Preview of the bar menu" />
        ) : (
          <p className="text-muted text-sm">{error ? "No preview." : "Rendering…"}</p>
        )}
      </div>
      {hasItems && error ? <Callout tone="error">{error}</Callout> : null}
      {hasItems && !error && warnings.length ? (
        <Callout tone="warning">
          {warnings.map((w) => (
            <p key={w} style={{ margin: 0 }}>
              {w}
            </p>
          ))}
        </Callout>
      ) : null}
    </section>
  );
}

export default function BarMenuPage() {
  const [bank, setBank] = useState<BarProductBank | null>(null);
  const [selection, setSelection] = useState<BarMenuSelection>(() => emptySelection());
  const [name, setName] = useState(UNTITLED);
  const { canEdit } = useAccess();
  const [savedId, setSavedId] = useState<string | null>(null);
  /** The menu as last saved or opened. Null while loading; "" once the saved copy is deleted, so it all counts as unsaved. */
  const [cleanSnapshot, setCleanSnapshot] = useState<string | null>(null);
  /** Bank changes since the open menu was saved; cleared when it's saved again. */
  const [changes, setChanges] = useState<string[]>([]);
  const [savedList, setSavedList] = useState<SavedListItem[]>([]);
  const [savedStorage, setSavedStorage] = useState<"r2" | "local" | "">("");
  const [savedOpen, setSavedOpen] = useState(false);
  const [savedNotice, setSavedNotice] = useState("");
  const [backgrounds, setBackgrounds] = useState<BackgroundItem[]>([]);
  const [defaultBackgroundKey, setDefaultBackgroundKey] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const snapshotOf = (s: BarMenuSelection, n: string) => JSON.stringify([s, n.trim()]);

  const refreshSaved = useCallback(async () => {
    try {
      const res = await fetch("/api/bar-menu/saved");
      if (!res.ok) throw new Error(await readResponseError(res, "Could not list saved bar menus."));
      const data = (await res.json()) as { storage: "r2" | "local"; items: SavedListItem[] };
      setSavedList(data.items);
      setSavedStorage(data.storage);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not list saved bar menus.");
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/bar-menu/bank");
        if (!res.ok) throw new Error(await readResponseError(res, "Could not load the product bank."));
        const data = (await res.json()) as { bank: BarProductBank };
        setBank(data.bank);
        const first = emptySelection(data.bank.tiers[0]?.id ?? "");
        setSelection(first);
        setCleanSnapshot(snapshotOf(first, UNTITLED));
      } catch (e) {
        setBank(emptyBarBank());
        setCleanSnapshot(snapshotOf(emptySelection(), UNTITLED));
        setError(e instanceof Error ? e.message : "Could not load the product bank.");
      }
    })();
    void refreshSaved();
    void (async () => {
      try {
        const [bgRes, appRes] = await Promise.all([fetch("/api/settings/backgrounds"), fetch("/api/settings")]);
        if (bgRes.ok) setBackgrounds(((await bgRes.json()) as { items: BackgroundItem[] }).items);
        if (appRes.ok) setDefaultBackgroundKey(((await appRes.json()) as AppSettings).defaultDisplayBackgroundKey);
      } catch {
        setBackgrounds([]);
      }
    })();
  }, [refreshSaved]);

  const dirty = cleanSnapshot !== null && snapshotOf(selection, name) !== cleanSnapshot;
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);
  // Links out of the page (the sidebar) ask too: the browser's warning only covers reloading or closing the tab.
  useLeaveGuard(dirty, "You have unsaved changes. Leave this page without saving them?");

  const update = (patch: Partial<BarMenuSelection>) => setSelection((s) => ({ ...s, ...patch }));
  const chosen = useMemo(() => new Set(selection.productIds), [selection.productIds]);
  const setChosen = (ids: string[], on: boolean) =>
    setSelection((s) => {
      const next = new Set(s.productIds);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return { ...s, productIds: [...next] };
    });

  const b = useMemo(() => bank ?? emptyBarBank(), [bank]);
  const printable = useMemo(() => buildPrintableBarMenu(b, selection), [b, selection]);
  const hasItems = printable.sections.some((s) => s.rows.length);
  const previewBody = useMemo(() => generateBody(printable, selection), [printable, selection]);
  const unpriced = useMemo(() => unpricedProducts(b, selection), [b, selection]);
  const tier = b.tiers.find((t) => t.id === selection.tierId);
  const selectedCount = selectedProducts(b, selection).length;
  const q = query.trim().toLowerCase();
  const defaultBackground = backgrounds.find((bg) => bg.key === defaultBackgroundKey);

  const download = async () => {
    setError("");
    if (
      unpriced.length &&
      !window.confirm(
        `${unpriced.length} ticked product${unpriced.length === 1 ? " has" : "s have"} no price at the ${tier?.name ?? "chosen"} tier and will print without one (${unpriced
          .slice(0, 3)
          .map((p) => p.name)
          .join(", ")}${unpriced.length > 3 ? "…" : ""}). Download anyway?`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/bar-menu/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: generateBody(printable, selection)
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Download failed."));
      const slug = name.trim() && name.trim() !== UNTITLED ? fileSlug(name) || "bar-menu" : "bar-menu";
      downloadBlob(await res.blob(), `${slug || "bar-menu"}.pdf`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed.");
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!bank) return;
    setError("");
    setBusy(true);
    try {
      // Products deleted from the bank since this menu was opened are dropped rather than kept as dead ids.
      const productIds = selection.productIds.filter((id) => bank.products.some((p) => p.id === id));
      const toSave = { ...selection, productIds };
      const res = await fetch("/api/bar-menu/saved", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...toSave,
          id: savedId ?? undefined,
          name: name.trim() || UNTITLED,
          tierName: tier?.name ?? "",
          snapshot: snapshotBarMenu(bank, toSave)
        })
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Save failed."));
      const data = (await res.json()) as { id: string };
      setSavedId(data.id);
      // Only drop the dead ids: anything else changed while saving stays, as an unsaved change.
      setSelection((s) => ({ ...s, productIds: s.productIds.filter((id) => bank.products.some((p) => p.id === id)) }));
      setCleanSnapshot(snapshotOf(toSave, name));
      setChanges([]);
      setSavedNotice(`Saved ${new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`);
      await eventLink.saved(data.id, name.trim() || UNTITLED);
      await refreshSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  };

  const open = async (id: string) => {
    if (dirty && !window.confirm("You have unsaved changes to this menu. Open another one anyway?")) return;
    setError("");
    setBusy(true);
    try {
      // Re-read the bank too, so the menu opens with today's prices and the change list is current.
      const [menuRes, bankRes] = await Promise.all([fetch(`/api/bar-menu/saved/${encodeURIComponent(id)}`), fetch("/api/bar-menu/bank")]);
      if (!menuRes.ok) throw new Error(await readResponseError(menuRes, "Could not open that menu."));
      if (!bankRes.ok) throw new Error(await readResponseError(bankRes, "Could not load the product bank."));
      const doc = (await menuRes.json()) as BarMenuSavedFile;
      const latest = ((await bankRes.json()) as { bank: BarProductBank }).bank;
      const loaded: BarMenuSelection = {
        tierId: doc.tierId,
        productIds: doc.productIds,
        hiddenPortions: doc.hiddenPortions,
        heading: doc.heading,
        footerNote: doc.footerNote,
        displayBackgroundKey: doc.displayBackgroundKey
      };
      eventLink.setPending(null);
      setBank(latest);
      setSelection(loaded);
      setName(doc.name);
      setSavedId(id);
      setCleanSnapshot(snapshotOf(loaded, doc.name));
      setChanges(barMenuChanges(latest, doc));
      setSavedNotice("");
      setSavedOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open that menu.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (item: SavedListItem) => {
    if (!window.confirm(`Delete the saved menu “${item.name}”? This can't be undone.`)) return;
    setError("");
    try {
      const res = await fetch(`/api/bar-menu/saved/${encodeURIComponent(item.id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await readResponseError(res, "Delete failed."));
      if (savedId === item.id) {
        setSavedId(null);
        setCleanSnapshot("");
        setSavedNotice("");
      }
      await refreshSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed.");
    }
  };

  const newMenu = () => {
    if (dirty && !window.confirm("You have unsaved changes to this menu. Start a new one anyway?")) return;
    eventLink.setPending(null);
    const fresh = emptySelection(b.tiers[0]?.id ?? "");
    setSelection(fresh);
    setName(UNTITLED);
    setSavedId(null);
    setChanges([]);
    setSavedNotice("");
    setCleanSnapshot(snapshotOf(fresh, UNTITLED));
  };

  const eventLink = useEventLink("barMenu", savedId, {
    // Loading the product bank resets the menu, so wait for it.
    ready: bank !== null,
    open,
    start: (event) => {
      setName(event.name);
      setCleanSnapshot(snapshotOf(selection, event.name));
    }
  });

  const togglePortion = (categoryId: string, portionId: string, on: boolean) =>
    setSelection((s) => {
      const hidden = new Set(s.hiddenPortions[categoryId] ?? []);
      if (on) hidden.delete(portionId);
      else hidden.add(portionId);
      const next = { ...s.hiddenPortions };
      if (hidden.size) next[categoryId] = [...hidden];
      else delete next[categoryId];
      return { ...s, hiddenPortions: next };
    });

  const bankEmpty = bank !== null && (!bank.products.length || !bank.tiers.length);

  return (
    <main className="page page--with-preview">
      <PageHeader
        title="Bar menus"
        description="Tick the products on this bar, pick a price tier and print a one-page A4 menu."
        actions={
          <>
            {canEdit ? (
              <>
                <input
                  className="header-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={MAX_BAR_SAVED_NAME_CHARS}
                  aria-label="Menu name"
                  placeholder="Menu name"
                />
                <button type="button" onClick={() => void save()} disabled={busy || !bank}>
                  <Save size={15} aria-hidden /> Save
                </button>
              </>
            ) : null}
            <button type="button" onClick={() => setSavedOpen(true)}>
              <FolderOpen size={15} aria-hidden /> Open
            </button>
            {canEdit ? (
              <button type="button" className="icon-btn icon-btn--bordered" onClick={newMenu} disabled={busy} aria-label="New menu" title="New menu">
                <FilePlus size={16} />
              </button>
            ) : null}
            <Link className="btn" href="/bar-menu/products">
              <Package size={15} aria-hidden /> Product bank
            </Link>
          </>
        }
      />
      {canEdit && (dirty || savedNotice) ? <p className="text-muted header-note">{dirty ? "Unsaved changes." : `${savedNotice}.`}</p> : null}

      <EventBar link={eventLink} docName={name.trim() || UNTITLED} details={() => (name.trim() === UNTITLED ? {} : { name })} />

      {savedOpen ? (
        <Modal title="Saved bar menus" onClose={() => setSavedOpen(false)}>
          {savedStorage === "local" ? (
            <Callout tone="info">
              R2 isn&apos;t configured — bar menus are stored on this server in <code>data/bar-menus/</code>.
            </Callout>
          ) : null}
          {savedList.length === 0 ? (
            <p className="text-muted" style={{ margin: 0 }}>
              No saved bar menus yet.
            </p>
          ) : (
            <ul className="list">
              {savedList.map((item) => (
                <li key={item.id} className={item.id === savedId ? "list-item list-item--active" : "list-item"}>
                  <div className="list-item-main">
                    <button type="button" className="list-item-title" disabled={busy} onClick={() => void open(item.id)}>
                      {item.name}
                    </button>
                    <span className="list-item-meta">
                      {item.tierName ? `${item.tierName} · ` : ""}
                      {savedLabel(item.savedAt, item.savedBy)}
                    </span>
                  </div>
                  <button type="button" className="btn-sm" disabled={busy} onClick={() => void open(item.id)}>
                    Open
                  </button>
                  {canEdit ? (
                    <button type="button" className="icon-btn icon-btn--sm btn-danger" aria-label={`Delete ${item.name}`} onClick={() => void remove(item)}>
                      <Trash2 size={15} />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Modal>
      ) : null}

      <div className="banq-layout banq-layout--preview">
        <div className="banq-main stack">
          {changes.length ? (
            <Callout tone="warning" onDismiss={() => setChanges([])}>
              <strong>
                The product bank has changed since this menu was saved. It now prints with today&apos;s details; save the
                menu to clear this.
              </strong>
              <ul>
                {changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </Callout>
          ) : null}

          {bankEmpty ? (
            <Callout tone="info">
              The product bank needs at least one price tier and one product.{" "}
              <Link className="text-link" href="/bar-menu/products">
                Set up the product bank
              </Link>
            </Callout>
          ) : null}

          <fieldset className="fieldset-plain stack" disabled={!canEdit}>
          <Section title="Menu settings">
            <div className="form-grid">
              <Field label="Price tier" hint={!tier && bank?.tiers.length ? "Choose the prices this bar charges." : undefined}>
                <select value={selection.tierId} onChange={(e) => update({ tierId: e.target.value })} disabled={!b.tiers.length}>
                  {!tier ? <option value="">Choose a tier</option> : null}
                  {b.tiers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name || "Untitled tier"}
                    </option>
                  ))}
                </select>
              </Field>
              <LogoPicker
                title="Background"
                items={backgrounds}
                value={selection.displayBackgroundKey ?? ""}
                onChange={(key) => update({ displayBackgroundKey: key || null })}
                emptyOption={{
                  label: defaultBackground ? `Default: ${defaultBackground.label}` : "Default",
                  value: "",
                  assetUrl: defaultBackground?.assetUrl
                }}
                disabled={busy || backgrounds.length === 0}
                manageHref="/settings"
                manageLabel="Manage backgrounds"
                portrait
              />
              <Field label={<>Heading <span className="optional">(optional)</span></>}>
                <input
                  value={selection.heading}
                  maxLength={MAX_BAR_HEADING_CHARS}
                  placeholder="e.g. Bar menu"
                  onChange={(e) => update({ heading: e.target.value })}
                />
              </Field>
              <Field label={<>Note at the foot <span className="optional">(optional)</span></>}>
                <input
                  value={selection.footerNote}
                  maxLength={MAX_BAR_FOOTER_NOTE_CHARS}
                  placeholder="e.g. Card payments only"
                  onChange={(e) => update({ footerNote: e.target.value })}
                />
              </Field>
            </div>
          </Section>

          <Section
            title="Products"
            description="Tick what this bar sells. Untick a portion to leave that column off the menu, e.g. no wine by the bottle."
            actions={
              <label className="bar-search">
                <Search size={14} aria-hidden />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a product" aria-label="Find a product" />
              </label>
            }
          >
            <div className="stack">
              {b.categories.map((category) => {
                const all = b.products.filter((p) => p.categoryId === category.id);
                const products = q ? all.filter((p) => p.name.toLowerCase().includes(q)) : all;
                if (!products.length) return null;
                const ticked = all.filter((p) => chosen.has(p.id)).length;
                const hidden = new Set(selection.hiddenPortions[category.id] ?? []);
                const shown = category.portions.filter((p) => !hidden.has(p.id));
                return (
                  <div key={category.id} className="bar-cat">
                    <div className="bar-cat-head">
                      <label className="bar-cat-check">
                        <input
                          type="checkbox"
                          checked={ticked === all.length && all.length > 0}
                          ref={(el) => {
                            if (el) el.indeterminate = ticked > 0 && ticked < all.length;
                          }}
                          onChange={(e) => setChosen(all.map((p) => p.id), e.target.checked)}
                        />
                        <span className="bar-cat-name">{category.title || "Untitled category"}</span>
                      </label>
                      <span className="badge">
                        {ticked}/{all.length}
                      </span>
                      {category.portions.length > 1 ? (
                        <div className="chip-group" role="group" aria-label={`${category.title} portions on this menu`}>
                          {category.portions.map((portion) => (
                            <label key={portion.id} className="chip chip--sm">
                              <input
                                type="checkbox"
                                checked={!hidden.has(portion.id)}
                                onChange={(e) => togglePortion(category.id, portion.id, e.target.checked)}
                              />
                              {portion.label || "—"}
                            </label>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <ul className="bar-pick-list">
                      {products.map((product) => {
                        const prices = product.prices[selection.tierId] ?? {};
                        const anyPrice = shown.some((p) => prices[p.id] !== undefined);
                        const on = chosen.has(product.id);
                        return (
                          <li key={product.id}>
                            <label className={`bar-pick${on ? " bar-pick--on" : ""}`}>
                              <input type="checkbox" checked={on} onChange={(e) => setChosen([product.id], e.target.checked)} />
                              <span className="bar-pick-name">{product.name || <em className="text-muted">Unnamed product</em>}</span>
                              <span className="bar-pick-prices">
                                {category.portions.map((portion) => (
                                  <span
                                    key={portion.id}
                                    className={`bar-pick-price${hidden.has(portion.id) ? " bar-pick-price--off" : ""}`}
                                    title={portion.label}
                                  >
                                    {prices[portion.id] !== undefined ? formatPence(prices[portion.id]!) : "—"}
                                  </span>
                                ))}
                              </span>
                              {on && !anyPrice && tier ? (
                                <span className="badge badge--warning" title={`No price at the ${tier.name} tier`}>
                                  No price
                                </span>
                              ) : null}
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
              {bank && !b.products.length ? <p className="text-muted" style={{ margin: 0 }}>No products yet.</p> : null}
              {q && b.products.length && !b.products.some((p) => p.name.toLowerCase().includes(q)) ? (
                <p className="text-muted" style={{ margin: 0 }}>No product matches “{query.trim()}”.</p>
              ) : null}
            </div>
          </Section>
          </fieldset>

          <Section title="Download" description="One A4 portrait page. The text is sized to fill the page and never runs onto a second one.">
            <div className="card-foot card-foot--inset card-foot--between">
              <span className="text-muted text-sm">
                {selectedCount} product{selectedCount === 1 ? "" : "s"}
                {tier ? ` · ${tier.name} prices` : ""}
              </span>
              <button type="button" className="btn-primary" onClick={() => void download()} disabled={busy || !hasItems || !tier}>
                <Download size={16} aria-hidden /> {busy ? "Working…" : "Download PDF"}
              </button>
            </div>
          </Section>
        </div>
        <BarMenuPreview body={previewBody} hasItems={hasItems && Boolean(tier)} />
      </div>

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
