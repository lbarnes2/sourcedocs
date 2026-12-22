"use client";

import { useAccess } from "@/app/components/CurrentUser";
import type { SavedBy } from "@/types/auth";
import { savedLabel } from "@/lib/format/savedLabel";
import {
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  closestCorners,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FilePlus, FolderOpen, GripVertical, Plus, Save, Trash2, X } from "lucide-react";
import { catSortableId, parseSortableId } from "@/app/buffet-menu/dndTypes";
import { fileSlug } from "@/lib/fileNames";
import { readResponseError } from "@/lib/http/readError";
import { downloadBlob } from "@/lib/pdf/pdfToPngExport";
import { LogoPicker } from "@/app/components/LogoPicker";
import { Callout, Modal, PageHeader, Section, Toasts } from "@/app/components/ui";
import {
  ALLERGENS,
  ALLERGENS_BY_ID,
  ALLERGEN_SUBTYPES,
  DETAILED_ALLERGEN_IDS,
  type AllergenDetail,
  type AllergenId,
  type DetailedAllergenId
} from "@/lib/buffetMenu/allergens";
import { MAX_BUFFET_ALLERGEN_NOTE_CHARS } from "@/lib/validation/limits";
import {
  BUFFET_UNCAT_CONTAINER,
  type BuffetMenuStore,
  containerKeys,
  createEmptyMenuStore,
  fromMenuState,
  newCategory,
  newItem,
  toMenuState
} from "@/lib/buffetMenu/menuStore";
import type { AppSettings } from "@/types/appSettings";
import type { BuffetMenuItem, BuffetMenuSettings } from "@/types/buffetMenu";
import { useLeaveGuard } from "@/app/components/useLeaveGuard";
import { EventBar } from "@/app/events/EventBar";
import { useEventLink } from "@/app/events/useEventLink";
import { fetchVenue } from "@/lib/venues/client";

type BackgroundItem = { key: string; label: string; assetUrl: string };

type Store = BuffetMenuStore;

type BuffetExportMode = "zip" | "display" | "matrix" | "labels" | "labelsA7";
const BUFFET_DOWNLOAD_FILE_NAMES: Record<BuffetExportMode, string> = {
  zip: "buffet-menu-documents.zip",
  display: "buffet-menu-display.pdf",
  matrix: "buffet-allergen-matrix.pdf",
  labels: "buffet-labels-a6.pdf",
  labelsA7: "buffet-labels-a7.pdf"
};

/** Allergens that contradict a dish's vegetarian / vegan label (e.g. a "vegan" dish containing milk). */
const NOT_VEGETARIAN: AllergenId[] = ["fish", "crustaceans", "molluscs"];
const NOT_VEGAN: AllergenId[] = [...NOT_VEGETARIAN, "milk", "eggs"];
function dietConflicts(item: BuffetMenuItem): string[] {
  const clash = item.vegan ? NOT_VEGAN : item.vegetarian ? NOT_VEGETARIAN : [];
  return ALLERGENS.filter((a) => clash.includes(a.id) && item.allergens[a.id]).map((a) => a.shortLabel);
}

function snapshotOf(store: BuffetMenuStore, name: string, venueLogoKey: string, displayBackgroundKey: string): string {
  return JSON.stringify([toMenuState(store), name, venueLogoKey, displayBackgroundKey]);
}

function findItemContainerLocal(store: Store, itemId: string): string | null {
  for (const k of containerKeys(store)) {
    if ((store.orderMap[k] || []).includes(itemId)) return k;
  }
  return null;
}

function resolveOverContainer(store: Store, overId: string): string | null {
  if (String(overId).startsWith("cat:")) {
    const p = parseSortableId(overId);
    if (p.kind === "cat" && store.categories.some((c) => c.id === p.value)) return p.value;
  }
  if (containerKeys(store).includes(overId)) return overId;
  return findItemContainerLocal(store, overId);
}

function applyItemDragEnd(store: Store, activeId: string, overId: string | null): Store {
  if (!overId) return store;
  const from = findItemContainerLocal(store, activeId);
  if (!from) return store;
  const to = resolveOverContainer(store, overId);
  if (!to) return store;
  if (from === to) {
    const list = [...(store.orderMap[from] || [])];
    const oldIndex = list.indexOf(activeId);
    if (oldIndex < 0) return store;
    let newIndex = list.indexOf(overId);
    if (newIndex < 0) {
      if (overId === from) newIndex = list.length - 1;
      else return store;
    }
    if (oldIndex === newIndex) return store;
    return {
      ...store,
      orderMap: { ...store.orderMap, [from]: arrayMove(list, oldIndex, newIndex) }
    };
  }
  const fromList = (store.orderMap[from] || []).filter((id) => id !== activeId);
  const toList = [...(store.orderMap[to] || [])];
  let insertIndex = toList.indexOf(overId);
  if (insertIndex < 0) insertIndex = toList.length;
  toList.splice(insertIndex, 0, activeId);
  const newCat = to === BUFFET_UNCAT_CONTAINER ? null : to;
  const item = store.items[activeId];
  if (!item) return store;
  return {
    ...store,
    orderMap: { ...store.orderMap, [from]: fromList, [to]: toList },
    items: { ...store.items, [activeId]: { ...item, categoryId: newCat } }
  };
}

function applyCategoryDragEnd(store: Store, activeId: string, overId: string | null): Store {
  if (!overId) return store;
  const a = parseSortableId(activeId);
  const o = parseSortableId(overId);
  if (a.kind !== "cat" || o.kind !== "cat") return store;
  const ids = store.categories.map((c) => c.id);
  const oldIndex = ids.indexOf(a.value);
  const newIndex = ids.indexOf(o.value);
  if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return store;
  const next = arrayMove([...store.categories], oldIndex, newIndex);
  return { ...store, categories: next };
}

type LogoItem = { key: string; label: string; assetUrl: string };

/** Categories only collide with categories, items only with items/containers, so nested lists don't fight. */
const collisionDetection: CollisionDetection = (args) => {
  const activeIsCategory = String(args.active.id).startsWith("cat:");
  return closestCorners({
    ...args,
    droppableContainers: args.droppableContainers.filter(
      (container) => String(container.id).startsWith("cat:") === activeIsCategory
    )
  });
};

function SortableCategoryBlock({
  id,
  title,
  itemCount,
  autoFocus,
  onTitle,
  onRemove,
  children
}: {
  id: string;
  title: string;
  itemCount: number;
  autoFocus: boolean;
  onTitle: (v: string) => void;
  onRemove: () => void;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: catSortableId(id) });
  const style = { transform: CSS.Translate.toString(transform), transition, opacity: isDragging ? 0.6 : 1 };
  return (
    <div ref={setNodeRef} style={style} className="menu-cat">
      <div className="menu-cat-head">
        <button type="button" className="drag-handle" aria-label="Drag to reorder category" {...attributes} {...listeners}>
          <GripVertical size={16} />
        </button>
        <input
          className="menu-cat-title"
          value={title}
          onChange={(e) => onTitle(e.target.value)}
          placeholder="Category name"
          autoFocus={autoFocus}
          onFocus={autoFocus ? (e) => e.target.select() : undefined}
          aria-label="Category name"
        />
        <span className="badge">{itemCount}</span>
        <button
          type="button"
          className="icon-btn icon-btn--sm btn-danger"
          onClick={onRemove}
          aria-label="Remove category"
          title="Remove category (its items move to Uncategorised)"
        >
          <Trash2 size={15} />
        </button>
      </div>
      {children}
    </div>
  );
}

const DETAIL_NOUN: Record<DetailedAllergenId, string> = { gluten: "cereal", nuts: "nut" };
const DETAIL_NOTE_PLACEHOLDER: Record<DetailedAllergenId, string> = {
  gluten: "Note for guests (optional), e.g. barley malt extract in the gravy",
  nuts: "Note for guests (optional), e.g. toasted almond flakes on top"
};

/**
 * Optional detail under a ticked Gluten or Tree nuts chip: which cereal / nut, gluten-free oats, and a guest note.
 * Collapsed to a single link until used, so the plain tick stays the quick path.
 */
function AllergenDetailEditor({
  allergenId,
  detail,
  onChange
}: {
  allergenId: DetailedAllergenId;
  detail: AllergenDetail | undefined;
  onChange: (next: AllergenDetail | undefined) => void;
}) {
  const hasDetail = Boolean(detail && (detail.types.length || detail.note));
  const [open, setOpen] = useState(hasDetail);
  const label = ALLERGENS_BY_ID[allergenId].shortLabel;
  const noun = DETAIL_NOUN[allergenId];
  if (!open && !hasDetail) {
    return (
      <button type="button" className="allergen-detail-add" onClick={() => setOpen(true)}>
        <Plus size={12} aria-hidden />
        Name the {noun} under {label}
      </button>
    );
  }
  const d: AllergenDetail = detail ?? { types: [] };
  const setTypes = (types: string[]) =>
    onChange({ ...d, types, glutenFreeOats: types.includes("oats") ? d.glutenFreeOats : undefined });
  return (
    <div className="allergen-detail" role="group" aria-label={`${label}: which ${noun}`}>
      <div className="allergen-detail-head">
        <span className="allergen-detail-label">
          {label}: which {noun}?
        </span>
        <button
          type="button"
          className="icon-btn icon-btn--sm"
          aria-label={`Clear ${label} detail`}
          title="Clear and go back to a plain tick"
          onClick={() => {
            onChange(undefined);
            setOpen(false);
          }}
        >
          <X size={14} />
        </button>
      </div>
      <div className="chip-group chip-group--allergens">
        {ALLERGEN_SUBTYPES[allergenId].map((s) => (
          <label key={s.id} className="chip chip--sm">
            <input
              type="checkbox"
              checked={d.types.includes(s.id)}
              onChange={(e) => {
                const picked = new Set(d.types);
                if (e.target.checked) picked.add(s.id);
                else picked.delete(s.id);
                setTypes(ALLERGEN_SUBTYPES[allergenId].map((x) => x.id).filter((x) => picked.has(x)));
              }}
            />
            {s.label}
          </label>
        ))}
        {allergenId === "gluten" && d.types.includes("oats") ? (
          <label className="chip chip--sm" title="Printed as GF Oats on the allergen matrix">
            <input
              type="checkbox"
              checked={Boolean(d.glutenFreeOats)}
              onChange={(e) => onChange({ ...d, glutenFreeOats: e.target.checked || undefined })}
            />
            Oats are certified gluten-free
          </label>
        ) : null}
      </div>
      <input
        className="allergen-detail-note"
        value={d.note ?? ""}
        maxLength={MAX_BUFFET_ALLERGEN_NOTE_CHARS}
        placeholder={DETAIL_NOTE_PLACEHOLDER[allergenId]}
        aria-label={`${label} note for guests`}
        onChange={(e) => onChange({ ...d, note: e.target.value })}
      />
    </div>
  );
}

function SortableItemRow({
  itemId,
  item,
  autoFocus,
  onChange,
  onRemove
}: {
  itemId: string;
  item: BuffetMenuItem;
  autoFocus: boolean;
  onChange: (next: BuffetMenuItem) => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: itemId });
  const style = { transform: CSS.Translate.toString(transform), transition, opacity: isDragging ? 0.6 : 1 };
  const conflicts = dietConflicts(item);
  return (
    <div ref={setNodeRef} style={style} className="menu-item">
      <button type="button" className="drag-handle" aria-label="Drag to reorder item" {...attributes} {...listeners}>
        <GripVertical size={16} />
      </button>
      <div className="menu-item-fields">
        <div className="menu-item-top">
          <input
            className="menu-item-title"
            value={item.title}
            onChange={(e) => onChange({ ...item, title: e.target.value })}
            placeholder="Dish name"
            autoFocus={autoFocus}
            aria-label="Dish name"
          />
          <label className="chip chip--diet" title="Vegetarian">
            <input
              type="checkbox"
              checked={item.vegetarian}
              onChange={(e) => {
                const v = e.target.checked;
                onChange({ ...item, vegetarian: v, vegan: v ? item.vegan : false });
              }}
            />
            Vegetarian
          </label>
          <label className="chip chip--diet" title="Vegan">
            <input
              type="checkbox"
              checked={item.vegan}
              onChange={(e) => {
                const v = e.target.checked;
                onChange({ ...item, vegan: v, vegetarian: v ? true : item.vegetarian });
              }}
            />
            Vegan
          </label>
        </div>
        <div className="chip-group chip-group--allergens" role="group" aria-label="Allergens">
          {ALLERGENS.map((a) => (
            <label key={a.id} className="chip chip--sm" title={a.fullLabel}>
              <input
                type="checkbox"
                checked={item.allergens[a.id as AllergenId]}
                onChange={(e) =>
                  onChange({
                    ...item,
                    allergens: { ...item.allergens, [a.id]: e.target.checked }
                  })
                }
              />
              {a.shortLabel}
            </label>
          ))}
        </div>
        {DETAILED_ALLERGEN_IDS.filter((id) => item.allergens[id]).map((id) => (
          <AllergenDetailEditor
            key={id}
            allergenId={id}
            detail={item.allergenDetail?.[id]}
            onChange={(d) => {
              const next = { ...item.allergenDetail };
              if (d) next[id] = d;
              else delete next[id];
              onChange({ ...item, allergenDetail: Object.keys(next).length ? next : undefined });
            }}
          />
        ))}
        {conflicts.length ? (
          <p className="menu-item-warning" role="alert">
            Marked {item.vegan ? "vegan" : "vegetarian"} but contains {conflicts.join(", ").toLowerCase()} — untick one
            or the other.
          </p>
        ) : null}
      </div>
      <button type="button" className="icon-btn icon-btn--sm btn-danger" onClick={onRemove} aria-label="Remove item">
        <X size={16} />
      </button>
    </div>
  );
}

function ItemColumnDrop({
  id,
  children,
  isEmpty,
  emptyLabel
}: {
  id: string;
  children: React.ReactNode;
  isEmpty: boolean;
  emptyLabel: string;
}) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div ref={setNodeRef} className={`menu-items${isOver ? " menu-items--over" : ""}`}>
      {children}
      {isEmpty ? <p className="menu-items-empty">{emptyLabel}</p> : null}
    </div>
  );
}

export default function BuffetMenuPage() {
  const [store, setStore] = useState<BuffetMenuStore>(() => createEmptyMenuStore());
  const [savedName, setSavedName] = useState("Untitled menu");
  const [savedId, setSavedId] = useState<string | null>(null);
  const [venueLogos, setVenueLogos] = useState<LogoItem[]>([]);
  const [logosConfigured, setLogosConfigured] = useState(false);
  const [venueLogoKey, setVenueLogoKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedList, setSavedList] = useState<{ id: string; name: string; savedAt: string; savedBy?: SavedBy }[]>([]);
  const [r2SaveEnabled, setR2SaveEnabled] = useState(false);
  const [savedStorage, setSavedStorage] = useState<"r2" | "local" | "">("");
  /** What the editor looked like when last saved, opened or cleared — anything else is an unsaved change. */
  const [cleanSnapshot, setCleanSnapshot] = useState(() => snapshotOf(createEmptyMenuStore(), "Untitled menu", "", ""));
  const [savedNotice, setSavedNotice] = useState("");
  /** Edited on the Settings page; read here so downloads include it. */
  const [settings, setSettings] = useState<BuffetMenuSettings | null>(null);
  const [backgrounds, setBackgrounds] = useState<BackgroundItem[]>([]);
  const [defaultBackgroundKey, setDefaultBackgroundKey] = useState("");
  /** "" = use the default from Settings. */
  const [displayBackgroundKey, setDisplayBackgroundKey] = useState("");
  const [savedOpen, setSavedOpen] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  /* Viewers print the menu as it was saved: nothing to drag. */
  const noSensors = useSensors();
  const { canEdit } = useAccess();

  const refreshSaved = useCallback(async () => {
    try {
      const res = await fetch("/api/buffet-menu/saved");
      const data = (await res.json()) as {
        configured?: boolean;
        storage?: "r2" | "local";
        items?: { id: string; name: string; savedAt: string; savedBy?: SavedBy }[];
      };
      setR2SaveEnabled(Boolean(data.configured));
      setSavedStorage(data.storage ?? "");
      if (data.configured && data.items) setSavedList(data.items);
      else setSavedList([]);
    } catch {
      setSavedList([]);
      setR2SaveEnabled(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/logos/venue");
        const data = (await res.json()) as { configured?: boolean; items?: LogoItem[] };
        setLogosConfigured(Boolean(data.configured));
        setVenueLogos(data.items ?? []);
      } catch {
        setVenueLogos([]);
      }
      await refreshSaved();
    })();
    void (async () => {
      try {
        const res = await fetch("/api/buffet-menu/settings");
        if (!res.ok) throw new Error(await readResponseError(res, "Could not load the allergen statement."));
        setSettings((await res.json()) as BuffetMenuSettings);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not load the allergen statement.");
      }
    })();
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

  const categoryIds = useMemo(() => store.categories.map((c) => catSortableId(c.id)), [store.categories]);

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const parsed = parseSortableId(active.id);
    if (parsed.kind === "cat") {
      setStore((s) => applyCategoryDragEnd(s, String(active.id), String(over.id)));
      return;
    }
    setStore((s) => applyItemDragEnd(s, parsed.value, String(over.id)));
  };

  /** The dish or category just added, so its name is ready to type into; forgotten once it's on the page. */
  const justAddedRef = useRef<string | null>(null);
  useEffect(() => {
    justAddedRef.current = null;
  });

  const addCategory = () => {
    const cat = newCategory();
    justAddedRef.current = cat.id;
    setStore((s) => ({
      ...s,
      categories: [...s.categories, cat],
      orderMap: { ...s.orderMap, [cat.id]: [] }
    }));
  };

  const removeCategory = (catId: string) => {
    setStore((s) => {
      const cat = s.categories.find((c) => c.id === catId);
      if (!cat) return s;
      const rem = { ...s.orderMap };
      const mov = rem[catId] ?? [];
      delete rem[catId];
      const u = [...(rem[BUFFET_UNCAT_CONTAINER] ?? []), ...mov];
      const nextItems = { ...s.items };
      for (const iid of mov) {
        const it = nextItems[iid];
        if (it) nextItems[iid] = { ...it, categoryId: null };
      }
      return {
        ...s,
        categories: s.categories.filter((c) => c.id !== catId),
        orderMap: { ...rem, [BUFFET_UNCAT_CONTAINER]: u },
        items: nextItems
      };
    });
  };

  const addItemTo = (containerId: string) => {
    const it = newItem(
      containerId === BUFFET_UNCAT_CONTAINER ? { categoryId: null } : { categoryId: containerId }
    );
    justAddedRef.current = it.id;
    setStore((s) => ({
      ...s,
      items: { ...s.items, [it.id]: it },
      orderMap: { ...s.orderMap, [containerId]: [...(s.orderMap[containerId] ?? []), it.id] }
    }));
  };

  const removeItem = (itemId: string) => {
    const title = store.items[itemId]?.title.trim();
    if (title && !window.confirm(`Remove ${title} from this menu?`)) return;
    setStore((s) => {
      const nextO = { ...s.orderMap };
      for (const k of Object.keys(nextO)) {
        nextO[k] = (nextO[k] || []).filter((id) => id !== itemId);
      }
      const { [itemId]: _, ...rest } = s.items;
      return { ...s, orderMap: nextO, items: rest };
    });
  };

  const updateItem = (item: BuffetMenuItem) => {
    setStore((s) => ({ ...s, items: { ...s.items, [item.id]: item } }));
  };

  const downloadExport = async (exportMode: BuffetExportMode) => {
    setError("");
    const clashing = Object.values(store.items).filter((item) => item.title.trim() && dietConflicts(item).length);
    if (
      clashing.length &&
      !window.confirm(
        `${clashing.length} dish${clashing.length === 1 ? " is" : "es are"} marked vegetarian or vegan but contain${
          clashing.length === 1 ? "s" : ""
        } an animal allergen (${clashing
          .slice(0, 3)
          .map((item) => item.title.trim())
          .join(", ")}${clashing.length > 3 ? "…" : ""}). Print anyway?`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const menu = toMenuState(store);
      const res = await fetch("/api/buffet-menu/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          menu,
          venueLogoKey: venueLogoKey || null,
          displayBackgroundKey: displayBackgroundKey || null,
          allergenStatement: settings?.showAllergenStatement ? settings.allergenStatement : "",
          export: exportMode
        })
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Generation failed."));
      // Prefix the menu's name so downloads for different menus don't overwrite each other.
      const slug = savedName.trim() !== "Untitled menu" ? fileSlug(savedName) : "";
      const prefix = slug ? `${slug}-` : "";
      downloadBlob(await res.blob(), `${prefix}${BUFFET_DOWNLOAD_FILE_NAMES[exportMode]}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed.");
    } finally {
      setBusy(false);
    }
  };

  const saveToCloud = async () => {
    setError("");
    setBusy(true);
    try {
      const menu = toMenuState(store);
      const res = await fetch("/api/buffet-menu/saved", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: savedId ?? undefined,
          name: savedName.trim() || "Untitled menu",
          menu,
          venueLogoKey: venueLogoKey || null,
          displayBackgroundKey: displayBackgroundKey || null
        })
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Save failed."));
      const j = (await res.json()) as { id: string };
      setSavedId(j.id);
      setCleanSnapshot(snapshotOf(store, savedName, venueLogoKey, displayBackgroundKey));
      setSavedNotice(`Saved ${new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`);
      await eventLink.saved(j.id, savedName.trim() || "Untitled menu");
      await refreshSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  };

  const loadSaved = async (id: string) => {
    if (dirty && !window.confirm("You have unsaved changes to this menu. Open another one anyway?")) return;
    setError("");
    setBusy(true);
    try {
      const res = await fetch(`/api/buffet-menu/saved/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(await readResponseError(res, "Could not load."));
      const doc = (await res.json()) as import("@/types/buffetMenu").BuffetMenuSavedFile;
      eventLink.setPending(null);
      setSavedName(doc.name);
      setSavedId(id);
      setVenueLogoKey(doc.venueLogoKey || "");
      setDisplayBackgroundKey(doc.displayBackgroundKey || "");
      const loaded = fromMenuState(doc.menu);
      setStore(loaded);
      setCleanSnapshot(snapshotOf(loaded, doc.name, doc.venueLogoKey || "", doc.displayBackgroundKey || ""));
      setSavedNotice("");
      setSavedOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Load failed.");
    } finally {
      setBusy(false);
    }
  };

  const deleteSaved = async (id: string, name: string) => {
    if (!window.confirm(`Delete the saved menu “${name}”? This can't be undone.`)) return;
    setError("");
    try {
      const res = await fetch(`/api/buffet-menu/saved/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await readResponseError(res, "Delete failed."));
      // Deleting the stored copy leaves what's on screen alone; it simply becomes an unsaved menu again.
      if (savedId === id) {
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
    setSavedId(null);
    setStore(createEmptyMenuStore());
    setSavedName("Untitled menu");
    setVenueLogoKey("");
    setDisplayBackgroundKey("");
    setCleanSnapshot(snapshotOf(createEmptyMenuStore(), "Untitled menu", "", ""));
    setSavedNotice("");
  };

  const eventLink = useEventLink("buffetMenu", savedId, {
    open: loadSaved,
    start: async (event) => {
      // Named after the event, with its venue's logo.
      const venue = event.venueId ? await fetchVenue(event.venueId).catch(() => null) : null;
      const logoKey = venue?.logoKey ?? "";
      setSavedName(event.name);
      setVenueLogoKey(logoKey);
      setCleanSnapshot(snapshotOf(createEmptyMenuStore(), event.name, logoKey, ""));
    }
  });

  const dirty = snapshotOf(store, savedName, venueLogoKey, displayBackgroundKey) !== cleanSnapshot;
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

  const uncatIds = store.orderMap[BUFFET_UNCAT_CONTAINER] ?? [];
  // Only named dishes print, so only they count towards having something to download.
  const itemTotal = Object.values(store.items).filter((item) => item.title.trim()).length;
  const statementPrinted = Boolean(settings?.showAllergenStatement && settings.allergenStatement.trim());
  const defaultBackground = backgrounds.find((b) => b.key === defaultBackgroundKey);

  const renderItems = (ids: string[]) =>
    ids.map((id) => {
      const it = store.items[id];
      if (!it) return null;
      return <SortableItemRow autoFocus={justAddedRef.current === id} key={id} itemId={id} item={it} onChange={updateItem} onRemove={() => removeItem(id)} />;
    });

  return (
    <main className="page">
      <PageHeader
        title="Buffet menus"
        description="Build the menu once with allergens, then print the display menu, allergen matrix and buffet labels."
        actions={
          <>
            {canEdit ? (
              <>
                <input
                  className="header-input"
                  value={savedName}
                  onChange={(e) => setSavedName(e.target.value)}
                  maxLength={200}
                  aria-label="Menu name"
                  placeholder="Menu name"
                />
                <button
                  type="button"
                  onClick={saveToCloud}
                  disabled={busy || !r2SaveEnabled}
                  title={!r2SaveEnabled ? "Saving isn't available" : undefined}
                >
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
          </>
        }
      />

      {canEdit && (dirty || savedNotice) ? (
        <p className="text-muted header-note">{dirty ? "Unsaved changes." : `${savedNotice}.`}</p>
      ) : null}

      <EventBar link={eventLink} docName={savedName.trim() || "Untitled menu"} details={() => (savedName.trim() === "Untitled menu" ? {} : { name: savedName })} />

      {savedOpen ? (
        <Modal title="Saved menus" onClose={() => setSavedOpen(false)}>
          {savedStorage === "local" ? (
            <Callout tone="warning">
              R2 isn&apos;t configured — menus are stored on this server in <code>data/buffet-menus/</code>.
            </Callout>
          ) : null}
          {!r2SaveEnabled ? (
            <Callout tone="warning">Saved menus couldn&apos;t be reached, so menus can&apos;t be saved or loaded.</Callout>
          ) : savedList.length === 0 ? (
            <p className="text-muted" style={{ margin: 0 }}>
              No saved menus yet.
            </p>
          ) : (
            <ul className="list">
              {savedList.map((s) => (
                <li key={s.id} className={s.id === savedId ? "list-item list-item--active" : "list-item"}>
                  <div className="list-item-main">
                    <button
                      type="button"
                      className="list-item-title"
                      disabled={busy}
                      onClick={() => void loadSaved(s.id)}
                    >
                      {s.name}
                    </button>
                    <span className="list-item-meta">{savedLabel(s.savedAt, s.savedBy)}</span>
                  </div>
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={busy}
                    onClick={() => void loadSaved(s.id)}
                  >
                    Open
                  </button>
                  {canEdit ? (
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm btn-danger"
                      aria-label={`Delete ${s.name}`}
                      onClick={() => void deleteSaved(s.id, s.name)}
                    >
                      <Trash2 size={15} />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Modal>
      ) : null}

      <Section
        title="Menu"
        description={
          canEdit
            ? "Drag the handles to reorder categories and dishes, or to move a dish between categories. Tick the allergens each dish contains."
            : "The menu as it was saved. Open another from Open, then print it below."
        }
      >
        <fieldset className="fieldset-plain buffet-menu-lock" disabled={!canEdit}>
        <DndContext sensors={canEdit ? sensors : noSensors} collisionDetection={collisionDetection} onDragEnd={onDragEnd}>
          <div className="stack">
            <div className="menu-cat menu-cat--uncat">
              <div className="menu-cat-head">
                <span className="menu-cat-label">Uncategorised</span>
                <span className="badge">{uncatIds.length}</span>
              </div>
              <ItemColumnDrop
                id={BUFFET_UNCAT_CONTAINER}
                isEmpty={uncatIds.length === 0}
                emptyLabel={store.categories.length ? "Drop dishes here to remove them from a category." : "No dishes yet."}
              >
                <SortableContext items={uncatIds} strategy={verticalListSortingStrategy}>
                  {renderItems(uncatIds)}
                </SortableContext>
              </ItemColumnDrop>
              {canEdit ? (
                <button type="button" className="btn-ghost btn-sm menu-add-item" onClick={() => addItemTo(BUFFET_UNCAT_CONTAINER)}>
                  <Plus size={14} aria-hidden /> Add dish
                </button>
              ) : null}
            </div>

            <SortableContext items={categoryIds} strategy={verticalListSortingStrategy}>
              {store.categories.map((c) => {
                const ids = store.orderMap[c.id] ?? [];
                return (
                  <SortableCategoryBlock
                    key={c.id}
                    id={c.id}
                    title={c.title}
                    itemCount={ids.length}
                    autoFocus={justAddedRef.current === c.id}
                    onTitle={(t) =>
                      setStore((s) => ({ ...s, categories: s.categories.map((x) => (x.id === c.id ? { ...x, title: t } : x)) }))
                    }
                    onRemove={() => removeCategory(c.id)}
                  >
                    <ItemColumnDrop id={c.id} isEmpty={ids.length === 0} emptyLabel="Drop dishes here or add one.">
                      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
                        {renderItems(ids)}
                      </SortableContext>
                    </ItemColumnDrop>
                    {canEdit ? (
                      <button type="button" className="btn-ghost btn-sm menu-add-item" onClick={() => addItemTo(c.id)}>
                        <Plus size={14} aria-hidden /> Add dish
                      </button>
                    ) : null}
                  </SortableCategoryBlock>
                );
              })}
            </SortableContext>

            {canEdit ? (
              <button type="button" className="btn-dashed" onClick={addCategory}>
                <Plus size={15} aria-hidden /> Add category
              </button>
            ) : null}
          </div>
        </DndContext>
        </fieldset>
      </Section>

      <Section
        title="Download"
        description="A4 display menu (no allergens shown), A4 landscape allergen matrix, and buffet labels at A6 (4 per sheet) or A7 (8 per sheet)."
      >
        <div className="form-grid">
          <LogoPicker
            title="Venue logo (matrix and labels)"
            items={venueLogos}
            value={venueLogoKey}
            onChange={setVenueLogoKey}
            emptyOption={{ label: "None", value: "" }}
            disabled={!logosConfigured || busy}
          />
          <LogoPicker
            title="Display menu background"
            items={backgrounds}
            value={displayBackgroundKey}
            onChange={setDisplayBackgroundKey}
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
        </div>
        <p className="text-muted text-sm" style={{ margin: "12px 0 0" }}>
          Allergen statement: {settings === null ? "…" : statementPrinted ? "printed on the matrix" : "not printed"}.{" "}
          <Link className="text-link" href="/settings">
            Edit in Settings
          </Link>
        </p>
        <div className="card-foot card-foot--inset card-foot--between">
          <div className="row">
            <button type="button" className="btn-sm" onClick={() => void downloadExport("display")} disabled={busy || itemTotal === 0}>
              Display menu
            </button>
            <button type="button" className="btn-sm" onClick={() => void downloadExport("matrix")} disabled={busy || itemTotal === 0}>
              Allergen matrix
            </button>
            <button type="button" className="btn-sm" onClick={() => void downloadExport("labels")} disabled={busy || itemTotal === 0}>
              A6 labels
            </button>
            <button type="button" className="btn-sm" onClick={() => void downloadExport("labelsA7")} disabled={busy || itemTotal === 0}>
              A7 labels
            </button>
          </div>
          <button type="button" className="btn-primary" onClick={() => void downloadExport("zip")} disabled={busy || itemTotal === 0}>
            <Download size={16} aria-hidden />
            {busy ? "Working…" : "Download all (ZIP)"}
          </button>
        </div>
      </Section>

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
