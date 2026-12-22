"use client";

import { EditOnly, useAccess } from "@/app/components/CurrentUser";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, ChevronLeft, ChevronRight, Copy, Plus, Save, Search, Trash2, X } from "lucide-react";
import { Callout, PageHeader, Section, Toasts } from "@/app/components/ui";
import { emptyBarBank, newBarId, parsePriceInput, priceInputText } from "@/lib/barMenu/menu";
import { readResponseError } from "@/lib/http/readError";
import {
  MAX_BAR_NAME_CHARS,
  MAX_BAR_PORTIONS,
  MAX_BAR_PORTION_LABEL_CHARS,
  MAX_BAR_TIERS
} from "@/lib/validation/limits";
import type { BarCategory, BarProduct, BarProductBank } from "@/types/barMenu";
import { useLeaveGuard } from "@/app/components/useLeaveGuard";

type Contents = Pick<BarProductBank, "tiers" | "categories" | "products">;

function contentsOf(bank: BarProductBank): Contents {
  return { tiers: bank.tiers, categories: bank.categories, products: bank.products };
}

function move<T>(list: T[], index: number, delta: number): T[] {
  const to = index + delta;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(to, 0, item!);
  return next;
}

/** A first bank to edit, laid out like a typical events bar. */
function starterContents(): Contents {
  const tier = { id: newBarId(), name: "Standard" };
  const cat = (title: string, portions: string[]): BarCategory => ({
    id: newBarId(),
    title,
    portions: portions.map((label) => ({ id: newBarId(), label }))
  });
  return {
    tiers: [tier],
    categories: [
      cat("Draught", ["Pint", "½ Pint"]),
      cat("Beer & Cider", ["Price"]),
      cat("Wine", ["125ml", "175ml", "Bottle"]),
      cat("Spirits", ["25ml", "50ml"]),
      cat("Mixers", ["Price"]),
      cat("Soft Drinks", ["Price"])
    ],
    products: []
  };
}

/** Price box that keeps what's typed until it loses focus, then stores pence (or clears the price). */
function PriceInput({
  pence,
  onChange,
  label
}: {
  pence: number | undefined;
  onChange: (pence: number | null) => void;
  label: string;
}) {
  const [text, setText] = useState(priceInputText(pence));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(priceInputText(pence));
  }, [pence, focused]);
  const parsed = parsePriceInput(text);
  return (
    <input
      className={`bar-price-input${parsed === undefined ? " bar-price-input--invalid" : ""}`}
      inputMode="decimal"
      value={text}
      placeholder="—"
      aria-label={label}
      aria-invalid={parsed === undefined}
      title={parsed === undefined ? "Type a price like 4.75, or leave blank if not sold" : undefined}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        setText(e.target.value);
        const value = parsePriceInput(e.target.value);
        if (value !== undefined) onChange(value);
      }}
      onBlur={() => {
        setFocused(false);
        if (parsePriceInput(text) !== undefined) setText(priceInputText(pence));
      }}
    />
  );
}

export default function BarProductBankPage() {
  const { canEdit } = useAccess();
  const [loaded, setLoaded] = useState<BarProductBank | null>(null);
  const [draft, setDraft] = useState<Contents>(() => contentsOf(emptyBarBank()));
  const [storage, setStorage] = useState<"r2" | "local" | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState<BarProductBank | null>(null);
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  /** Products added or renamed during this search: they stay in view even when they don't match it. */
  const [keepShown, setKeepShown] = useState<Set<string>>(() => new Set());
  const keep = (id: string) => setKeepShown((ids) => (ids.has(id) ? ids : new Set(ids).add(id)));
  const search = (text: string) => {
    setQuery(text);
    setKeepShown(new Set());
  };
  /** "" = edit every tier side by side. */
  const [tierFilter, setTierFilter] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/bar-menu/bank");
        if (!res.ok) throw new Error(await readResponseError(res, "Could not load the product bank."));
        const data = (await res.json()) as { bank: BarProductBank; storage: "r2" | "local" };
        setLoaded(data.bank);
        setDraft(contentsOf(data.bank));
        setStorage(data.storage);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not load the product bank.");
      }
    })();
  }, []);

  const dirty = loaded !== null && JSON.stringify(draft) !== JSON.stringify(contentsOf(loaded));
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

  const shownTiers = tierFilter ? draft.tiers.filter((t) => t.id === tierFilter) : draft.tiers;
  const q = query.trim().toLowerCase();
  const productsByCategory = useMemo(() => {
    const map = new Map<string, BarProduct[]>();
    for (const product of draft.products) {
      if (q && !product.name.toLowerCase().includes(q) && !keepShown.has(product.id)) continue;
      map.set(product.categoryId, [...(map.get(product.categoryId) ?? []), product]);
    }
    return map;
  }, [draft.products, q, keepShown]);

  const save = async () => {
    if (!loaded) return;
    setError("");
    // A price box that can't be read keeps its old price; say so rather than save something the user didn't mean.
    const invalid = document.querySelectorAll(".bar-price-input--invalid").length;
    if (invalid) {
      setError(`${invalid} price${invalid === 1 ? " isn't" : "s aren't"} a number (outlined in red). Fix or clear ${invalid === 1 ? "it" : "them"}, then save.`);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/bar-menu/bank", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseRevision: loaded.revision, ...draft })
      });
      if (res.status === 409) {
        const data = (await res.json()) as { bank: BarProductBank };
        setStale(data.bank);
        return;
      }
      if (!res.ok) throw new Error(await readResponseError(res, "Save failed."));
      const data = (await res.json()) as { bank: BarProductBank };
      setLoaded(data.bank);
      // Anything changed while saving stays in the draft, as an unsaved change.
      setDraft((d) => (d === draft ? contentsOf(data.bank) : d));
      setStale(null);
      setNotice(`Saved ${new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  };

  /* ---- tiers ---- */
  const addTier = () =>
    setDraft((d) => ({ ...d, tiers: [...d.tiers, { id: newBarId(), name: `Tier ${d.tiers.length + 1}` }] }));
  const duplicateTier = (tierId: string) =>
    setDraft((d) => {
      const source = d.tiers.find((t) => t.id === tierId);
      if (!source) return d;
      const copy = { id: newBarId(), name: `${source.name} copy` };
      return {
        ...d,
        tiers: [...d.tiers, copy],
        products: d.products.map((p) => (p.prices[tierId] ? { ...p, prices: { ...p.prices, [copy.id]: { ...p.prices[tierId] } } } : p))
      };
    });
  const removeTier = (tierId: string) => {
    const tier = draft.tiers.find((t) => t.id === tierId);
    if (!tier || !window.confirm(`Delete the "${tier.name}" tier and every price in it? Saved menus using it will ask for another tier.`)) return;
    if (tierFilter === tierId) setTierFilter("");
    setDraft((d) => ({
      ...d,
      tiers: d.tiers.filter((t) => t.id !== tierId),
      products: d.products.map((p) => {
        const { [tierId]: _, ...rest } = p.prices;
        return { ...p, prices: rest };
      })
    }));
  };

  /* ---- categories ---- */
  const updateCategory = (id: string, patch: Partial<BarCategory>) =>
    setDraft((d) => ({ ...d, categories: d.categories.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
  const addCategory = () =>
    setDraft((d) => ({
      ...d,
      categories: [...d.categories, { id: newBarId(), title: "New category", portions: [{ id: newBarId(), label: "Price" }] }]
    }));
  const removeCategory = (category: BarCategory) => {
    const count = draft.products.filter((p) => p.categoryId === category.id).length;
    if (count && !window.confirm(`Delete "${category.title}" and its ${count} product${count === 1 ? "" : "s"}?`)) return;
    setDraft((d) => ({
      ...d,
      categories: d.categories.filter((c) => c.id !== category.id),
      products: d.products.filter((p) => p.categoryId !== category.id)
    }));
  };
  const removePortion = (category: BarCategory, portionId: string) => {
    const priced = draft.products.some(
      (p) => p.categoryId === category.id && Object.values(p.prices).some((prices) => prices[portionId] !== undefined)
    );
    const label = category.portions.find((p) => p.id === portionId)?.label ?? "this portion";
    if (priced && !window.confirm(`Remove "${label}" from ${category.title}? Its prices will be deleted.`)) return;
    setDraft((d) => ({
      ...d,
      categories: d.categories.map((c) => (c.id === category.id ? { ...c, portions: c.portions.filter((p) => p.id !== portionId) } : c)),
      products: d.products.map((p) =>
        p.categoryId !== category.id
          ? p
          : {
              ...p,
              prices: Object.fromEntries(
                Object.entries(p.prices).map(([tier, prices]) => {
                  const { [portionId]: _, ...rest } = prices;
                  return [tier, rest];
                })
              )
            }
      )
    }));
  };

  /* ---- products ---- */
  const updateProduct = (id: string, patch: Partial<BarProduct>) =>
    setDraft((d) => ({ ...d, products: d.products.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
  const setPrice = (product: BarProduct, tierId: string, portionId: string, pence: number | null) => {
    setDraft((d) => ({
      ...d,
      products: d.products.map((p) => {
        if (p.id !== product.id) return p;
        const tierPrices = { ...(p.prices[tierId] ?? {}) };
        if (pence === null) delete tierPrices[portionId];
        else tierPrices[portionId] = pence;
        return { ...p, prices: { ...p.prices, [tierId]: tierPrices } };
      })
    }));
  };
  const addProduct = (categoryId: string) => {
    const id = newBarId();
    keep(id);
    setDraft((d) => ({ ...d, products: [...d.products, { id, name: "", categoryId, prices: {} }] }));
  };
  /** Moves a product past its neighbour in the same category (bank order is print order). */
  const moveProduct = (product: BarProduct, delta: number) =>
    setDraft((d) => {
      const siblings = d.products.filter((p) => p.categoryId === product.categoryId);
      const at = siblings.findIndex((p) => p.id === product.id);
      const other = siblings[at + delta];
      if (!other) return d;
      const i = d.products.findIndex((p) => p.id === product.id);
      const j = d.products.findIndex((p) => p.id === other.id);
      const next = [...d.products];
      next[i] = other;
      next[j] = product;
      return { ...d, products: next };
    });
  /** Carries prices across by portion name (then position), since each category has its own portions. */
  const moveToCategory = (product: BarProduct, categoryId: string) =>
    setDraft((d) => {
      const from = d.categories.find((c) => c.id === product.categoryId);
      const to = d.categories.find((c) => c.id === categoryId);
      if (!from || !to) return d;
      const target = (portionId: string) => {
        const index = from.portions.findIndex((p) => p.id === portionId);
        const label = from.portions[index]?.label.trim().toLowerCase();
        return (to.portions.find((p) => p.label.trim().toLowerCase() === label) ?? to.portions[index])?.id;
      };
      const prices: BarProduct["prices"] = {};
      for (const [tierId, tierPrices] of Object.entries(product.prices)) {
        prices[tierId] = {};
        for (const [portionId, pence] of Object.entries(tierPrices)) {
          const id = target(portionId);
          if (id && prices[tierId]![id] === undefined) prices[tierId]![id] = pence;
        }
      }
      // Moved products go to the end of their new category.
      const moved = { ...product, categoryId, prices };
      return { ...d, products: [...d.products.filter((p) => p.id !== product.id), moved] };
    });
  const removeProduct = (product: BarProduct) => {
    if (product.name.trim() && !window.confirm(`Delete ${product.name} from the product bank?`)) return;
    setDraft((d) => ({ ...d, products: d.products.filter((p) => p.id !== product.id) }));
  };

  const empty = loaded !== null && !draft.tiers.length && !draft.categories.length && !draft.products.length;

  return (
    <main className="page page--wide">
      <PageHeader
        title="Bar product bank"
        description="Every product your bars sell, with a price for each portion in each price tier. Bar menus are built from this list."
        actions={
          <>
            <Link className="btn" href="/bar-menu">
              <ArrowLeft size={15} aria-hidden /> Bar menus
            </Link>
            <EditOnly>
              <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy || !dirty}>
                <Save size={15} aria-hidden /> {busy ? "Saving…" : "Save bank"}
              </button>
            </EditOnly>
          </>
        }
      />
      {canEdit && (dirty || notice) ? <p className="text-muted header-note">{dirty ? "Unsaved changes." : `${notice}.`}</p> : null}

      {storage === "local" ? (
        <Callout tone="info">
          R2 isn&apos;t configured — the product bank is stored on this server in <code>data/bar-menu/</code>.
        </Callout>
      ) : null}

      {stale ? (
        <Callout tone="warning">
          Someone saved the product bank since you opened it, so your changes weren&apos;t saved.{" "}
          <button
            type="button"
            className="text-button"
            onClick={() => {
              if (!window.confirm("Discard your changes and load the latest product bank?")) return;
              setLoaded(stale);
              setDraft(contentsOf(stale));
              setStale(null);
            }}
          >
            Load the latest copy
          </button>{" "}
          (your changes here will be lost), or copy your edits somewhere first.
        </Callout>
      ) : null}

      <fieldset className="fieldset-plain stack" disabled={!canEdit}>
      {empty && canEdit ? (
        <Section title="Get started">
          <p className="text-muted" style={{ marginTop: 0 }}>
            Start with the usual bar categories (Draught, Beer &amp; Cider, Wine, Spirits, Mixers, Soft Drinks) and a
            Standard price tier, or build your own from scratch.
          </p>
          <div className="row">
            <button type="button" className="btn-primary" onClick={() => setDraft(starterContents())}>
              Use the usual categories
            </button>
            <button type="button" onClick={addTier}>
              Start from scratch
            </button>
          </div>
        </Section>
      ) : null}

      <Section
        title="Price tiers"
        description="Each tier is its own price list, e.g. Student, Standard or Corporate. Pick one when you build a menu."
      >
        <div className="bar-tier-list">
          {draft.tiers.map((tier, i) => (
            <div key={tier.id} className="bar-tier">
              <input
                value={tier.name}
                maxLength={MAX_BAR_NAME_CHARS}
                aria-label="Tier name"
                onChange={(e) =>
                  setDraft((d) => ({ ...d, tiers: d.tiers.map((t) => (t.id === tier.id ? { ...t, name: e.target.value } : t)) }))
                }
              />
              <button type="button" className="icon-btn icon-btn--sm" aria-label={`Move ${tier.name} left`} disabled={i === 0} onClick={() => setDraft((d) => ({ ...d, tiers: move(d.tiers, i, -1) }))}>
                <ChevronLeft size={14} />
              </button>
              <button type="button" className="icon-btn icon-btn--sm" aria-label={`Move ${tier.name} right`} disabled={i === draft.tiers.length - 1} onClick={() => setDraft((d) => ({ ...d, tiers: move(d.tiers, i, 1) }))}>
                <ChevronRight size={14} />
              </button>
              <button type="button" className="icon-btn icon-btn--sm" title="Duplicate with its prices" aria-label={`Duplicate ${tier.name}`} disabled={draft.tiers.length >= MAX_BAR_TIERS} onClick={() => duplicateTier(tier.id)}>
                <Copy size={14} />
              </button>
              <button type="button" className="icon-btn icon-btn--sm btn-danger" aria-label={`Delete ${tier.name}`} onClick={() => removeTier(tier.id)}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <button type="button" className="btn-dashed btn-sm" onClick={addTier} disabled={draft.tiers.length >= MAX_BAR_TIERS}>
            <Plus size={14} aria-hidden /> Add tier
          </button>
        </div>
      </Section>

      <Section
        title="Products"
        description="Leave a price blank where a product isn't sold in that portion. Products print in this order on every menu."
        actions={
          <div className="row">
            <label className="bar-search">
              <Search size={14} aria-hidden />
              <input value={query} onChange={(e) => search(e.target.value)} placeholder="Find a product" aria-label="Find a product" />
            </label>
            {draft.tiers.length > 1 ? (
              <select className="select-sm" value={tierFilter} onChange={(e) => setTierFilter(e.target.value)} aria-label="Tiers shown">
                <option value="">All tiers</option>
                {draft.tiers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name || "Untitled tier"} only
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        }
      >
        {!draft.tiers.length && draft.categories.length ? (
          <Callout tone="warning">Add a price tier above before entering prices.</Callout>
        ) : null}
        <div className="stack">
          {draft.categories.map((category, ci) => {
            const products = productsByCategory.get(category.id) ?? [];
            const allInCategory = draft.products.filter((p) => p.categoryId === category.id);
            if (q && !products.length) return null;
            return (
              <div key={category.id} className="bar-cat">
                <div className="bar-cat-head">
                  <input
                    className="bar-cat-title"
                    value={category.title}
                    maxLength={MAX_BAR_NAME_CHARS}
                    aria-label="Category name"
                    onChange={(e) => updateCategory(category.id, { title: e.target.value })}
                  />
                  <span className="badge">{allInCategory.length}</span>
                  <div className="bar-portions" role="group" aria-label={`${category.title} portions`}>
                    <span className="text-muted text-sm">Portions:</span>
                    {category.portions.map((portion, pi) => (
                      <span key={portion.id} className="bar-portion">
                        {pi > 0 ? (
                          <button
                            type="button"
                            className="icon-btn icon-btn--sm"
                            aria-label={`Move ${portion.label || "portion"} left`}
                            onClick={() => updateCategory(category.id, { portions: move(category.portions, pi, -1) })}
                          >
                            <ChevronLeft size={12} />
                          </button>
                        ) : null}
                        <input
                          value={portion.label}
                          maxLength={MAX_BAR_PORTION_LABEL_CHARS}
                          aria-label="Portion name"
                          size={Math.max(4, portion.label.length + 1)}
                          onChange={(e) =>
                            updateCategory(category.id, {
                              portions: category.portions.map((p) => (p.id === portion.id ? { ...p, label: e.target.value } : p))
                            })
                          }
                        />
                        {pi < category.portions.length - 1 ? (
                          <button
                            type="button"
                            className="icon-btn icon-btn--sm"
                            aria-label={`Move ${portion.label || "portion"} right`}
                            onClick={() => updateCategory(category.id, { portions: move(category.portions, pi, 1) })}
                          >
                            <ChevronRight size={12} />
                          </button>
                        ) : null}
                        {category.portions.length > 1 ? (
                          <button type="button" className="icon-btn icon-btn--sm" aria-label={`Remove ${portion.label}`} onClick={() => removePortion(category, portion.id)}>
                            <X size={12} />
                          </button>
                        ) : null}
                      </span>
                    ))}
                    {category.portions.length < MAX_BAR_PORTIONS ? (
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        onClick={() => updateCategory(category.id, { portions: [...category.portions, { id: newBarId(), label: "" }] })}
                      >
                        <Plus size={13} aria-hidden /> Portion
                      </button>
                    ) : null}
                  </div>
                  <div className="bar-cat-actions">
                    <button type="button" className="icon-btn icon-btn--sm" aria-label={`Move ${category.title} up`} disabled={ci === 0} onClick={() => setDraft((d) => ({ ...d, categories: move(d.categories, ci, -1) }))}>
                      <ArrowUp size={14} />
                    </button>
                    <button type="button" className="icon-btn icon-btn--sm" aria-label={`Move ${category.title} down`} disabled={ci === draft.categories.length - 1} onClick={() => setDraft((d) => ({ ...d, categories: move(d.categories, ci, 1) }))}>
                      <ArrowDown size={14} />
                    </button>
                    <button type="button" className="icon-btn icon-btn--sm btn-danger" aria-label={`Delete ${category.title}`} onClick={() => removeCategory(category)}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {products.length ? (
                  <div className="bar-table-wrap">
                    <table className="bar-table">
                      <thead>
                        <tr>
                          <th rowSpan={shownTiers.length > 1 ? 2 : 1}>Product</th>
                          {category.portions.map((portion) => (
                            <th key={portion.id} colSpan={Math.max(1, shownTiers.length)} className="bar-table-portion">
                              {portion.label || "—"}
                              {shownTiers.length === 1 ? <span className="bar-table-tier"> · {shownTiers[0]!.name}</span> : null}
                            </th>
                          ))}
                          <th rowSpan={shownTiers.length > 1 ? 2 : 1} aria-label="Actions" />
                        </tr>
                        {shownTiers.length > 1 ? (
                          <tr>
                            {category.portions.flatMap((portion) =>
                              shownTiers.map((tier) => (
                                <th key={`${portion.id}-${tier.id}`} className="bar-table-tier">
                                  {tier.name}
                                </th>
                              ))
                            )}
                          </tr>
                        ) : null}
                      </thead>
                      <tbody>
                        {products.map((product, pi) => (
                          <tr key={product.id}>
                            <td className="bar-table-name">
                              <input
                                value={product.name}
                                maxLength={MAX_BAR_NAME_CHARS}
                                placeholder="Product name"
                                aria-label="Product name"
                                autoFocus={!product.name}
                                onChange={(e) => {
                                  keep(product.id);
                                  updateProduct(product.id, { name: e.target.value });
                                }}
                              />
                            </td>
                            {category.portions.flatMap((portion) =>
                              shownTiers.map((tier) => (
                                <td key={`${portion.id}-${tier.id}`} className="bar-table-price">
                                  <PriceInput
                                    pence={product.prices[tier.id]?.[portion.id]}
                                    label={`${product.name || "Product"} ${portion.label} ${tier.name} price`}
                                    onChange={(pence) => setPrice(product, tier.id, portion.id, pence)}
                                  />
                                </td>
                              ))
                            )}
                            <td className="bar-table-actions">
                              <select
                                className="select-sm"
                                value={product.categoryId}
                                aria-label="Move to category"
                                title="Move to another category"
                                onChange={(e) => moveToCategory(product, e.target.value)}
                              >
                                {draft.categories.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.title || "Untitled"}
                                  </option>
                                ))}
                              </select>
                              <button type="button" className="icon-btn icon-btn--sm" aria-label="Move up" disabled={q !== "" || pi === 0} onClick={() => moveProduct(product, -1)}>
                                <ArrowUp size={14} />
                              </button>
                              <button type="button" className="icon-btn icon-btn--sm" aria-label="Move down" disabled={q !== "" || pi === products.length - 1} onClick={() => moveProduct(product, 1)}>
                                <ArrowDown size={14} />
                              </button>
                              <button type="button" className="icon-btn icon-btn--sm btn-danger" aria-label={`Delete ${product.name || "product"}`} onClick={() => removeProduct(product)}>
                                <Trash2 size={14} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
                <button type="button" className="btn-ghost btn-sm" onClick={() => addProduct(category.id)}>
                  <Plus size={14} aria-hidden /> Add product
                </button>
              </div>
            );
          })}
          {q && !productsByCategory.size ? (
            <p className="text-muted" style={{ margin: 0 }}>
              No product matches “{query.trim()}”.
            </p>
          ) : null}
          {!q ? (
            <button type="button" className="btn-dashed" onClick={addCategory}>
              <Plus size={15} aria-hidden /> Add category
            </button>
          ) : null}
        </div>
      </Section>
      </fieldset>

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
