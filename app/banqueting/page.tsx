"use client";

import { useAccess } from "@/app/components/CurrentUser";
import type { SavedBy } from "@/types/auth";
import { savedLabel } from "@/lib/format/savedLabel";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import Papa from "papaparse";
import { Download, FilePlus, FileSpreadsheet, FolderOpen, Plus, Save, Trash2, X } from "lucide-react";
import { MenuCardEditor, emptyMenuCardLayout } from "@/app/banqueting/MenuCardEditor";
import { PreviewPanel } from "@/app/banqueting/PreviewPanel";
import { ReuploadReview } from "@/app/banqueting/ReuploadReview";
import { LogoPicker } from "@/app/components/LogoPicker";
import {
  Callout,
  ColorField,
  Disclosure,
  Dropzone,
  Field,
  Modal,
  PageHeader,
  Section,
  Segmented,
  Switch,
  Tabs,
  Toasts
} from "@/app/components/ui";
import { autoDetectMapping, canonicalColumns, getRequiredMappingIssues } from "@/lib/csv/mapping";
import { excelFileToCsvText, isExcelFile } from "@/lib/csv/excelToCsv";
import { readTextFile } from "@/lib/csv/readTextFile";
import { toTitleCaseName } from "@/lib/event/titleCase";
import { fileSlug } from "@/lib/fileNames";
import { NumericInput } from "@/app/floorplans/NumericInput";
import { normalizeDietary, validateGuests } from "@/lib/csv/validation";
import {
  defaultFloorplanSettings,
  defaultMenuBookletSettings,
  defaultPlaceCardSettings,
  defaultTableCardSettings,
  defaultTablePlanSettings,
  defaultThemeSettings
} from "@/lib/defaults";
import { applyDishShortOverridesToGuests, rewriteDishWithShortOverride } from "@/lib/dish/applyOverrides";
import { buildKitchenSummary, kitchenSummaryToRows } from "@/lib/docs/kitchenSummary";
import { augmentMenuLongNamesForDuplicateGroups, menuDishKeysForCourse } from "@/lib/docs/menuCards";
import { resolveMenuLongNames } from "@/lib/dish/overrideConflicts";
import { buildEventModel } from "@/lib/event/model";
import { splitFullName } from "@/lib/event/surname";
import { compareTables, formatTableLabel } from "@/lib/event/tableLabel";
import { parseCsv } from "@/lib/csv/normalize";
import { planReupload } from "@/lib/guests/reupload";
import { applySetMenu, emptySetMenu } from "@/lib/event/setMenu";
import { readResponseError } from "@/lib/http/readError";
import { PAPER_SIZE_OPTIONS } from "@/lib/paperSizes";
import { downloadBlob, downloadPdfBlobAsPngs, downloadPdfBlobsAsPngZip } from "@/lib/pdf/pdfToPngExport";
import type {
  ColumnMapping,
  DishMenuDuplicateGroup,
  DishNameOverride,
  DocumentType,
  EventProjectFile,
  GuestRecord,
  MenuCardLayout,
  PaperSize,
  ProfileSettings,
  ProjectListItem,
  SetMenu
} from "@/types";
import { useLeaveGuard } from "@/app/components/useLeaveGuard";
import { EventBar } from "@/app/events/EventBar";
import { useEventLink } from "@/app/events/useEventLink";
import { eventDateText, parseWrittenDate } from "@/lib/events/date";
import { fetchVenue } from "@/lib/venues/client";

const DOCUMENTS: Array<{ id: DocumentType; label: string; description: string }> = [
  { id: "tablePlanByTable", label: "Table plan · by table", description: "Guests listed under each table" },
  { id: "tablePlanByPerson", label: "Table plan · by person", description: "A–Z guest list with table numbers" },
  { id: "placeCards", label: "Place cards", description: "Six per sheet, with logo backs" },
  { id: "menuBooklet", label: "Menu card", description: "Two A4 landscape sheets, half-page layout" },
  { id: "servicePlan", label: "Service plan", description: "Dish totals by table, dietary highlighted" },
  { id: "tableCards", label: "Table cards", description: "A4 tent card per table, with its guests" },
  { id: "kitchenSummary", label: "Kitchen summary", description: "Dish totals and a table-by-dish grid on one sheet" }
];

const COLUMN_LABELS: Record<string, string> = {
  table: "Table",
  name: "Full name",
  firstName: "First name",
  lastName: "Last name",
  starter: "Starter",
  main: "Main",
  dessert: "Dessert",
  dietary: "Dietary"
};

type SettingsTab = "branding" | "tablePlans" | "placeCards" | "menu" | "dishes";

const PAPER_OPTIONS = PAPER_SIZE_OPTIONS.map((o) => ({ value: o.value, label: o.value }));
const ORIENTATION_OPTIONS = [
  { value: "portrait" as const, label: "Portrait" },
  { value: "landscape" as const, label: "Landscape" }
];
const DENSITY_OPTIONS = [
  { value: "auto" as const, label: "Auto" },
  { value: "manual" as const, label: "Manual" }
];

const DOCUMENT_IMAGE_BASENAMES: Record<DocumentType, string> = {
  tablePlanByTable: "table-plan-by-table",
  tablePlanByPerson: "table-plan-by-person",
  placeCards: "place-cards",
  menuBooklet: "menu-booklet",
  servicePlan: "service-plan",
  tableCards: "table-cards",
  kitchenSummary: "kitchen-summary",
  floorplan: "floorplan"
};

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("Failed to read image."));
    reader.readAsDataURL(blob);
  });
}

function exportBaseName(input: string): string {
  return fileSlug(input) || "event-docs";
}

function logoAssetUrl(kind: "client" | "venue", key: string): string {
  return `/api/logos/${kind}/asset?key=${encodeURIComponent(key)}`;
}

/** Reads per-document layout notices sent by /api/generate. */
function readGenerationWarnings(response: Response): string[] {
  const raw = response.headers.get("X-Generation-Warnings");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(decodeURIComponent(raw)) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** Library logos are sent by key and loaded server-side, keeping request bodies small. */
function themeForRequest(
  theme: typeof defaultThemeSettings,
  clientLogoKey: string | null,
  venueLogoKey: string | null
): typeof defaultThemeSettings {
  return {
    ...theme,
    clientLogoDataUrl: clientLogoKey ? undefined : theme.clientLogoDataUrl,
    venueLogoDataUrl: venueLogoKey ? undefined : theme.venueLogoDataUrl
  };
}

function hexToRgb01(hex: string): { r: number; g: number; b: number } {
  const cleaned = hex.replace("#", "").trim();
  const full = cleaned.length === 3 ? cleaned.split("").map((c) => `${c}${c}`).join("") : cleaned;
  const numeric = Number.parseInt(full, 16);
  return {
    r: ((numeric >> 16) & 255) / 255,
    g: ((numeric >> 8) & 255) / 255,
    b: (numeric & 255) / 255
  };
}

function relativeLuminance(r: number, g: number, b: number): number {
  const normalize = (channel: number) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  const rr = normalize(r);
  const gg = normalize(g);
  const bb = normalize(b);
  return 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
}

async function estimateLogoLuminance(dataUrl: string): Promise<number | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        const sampleW = Math.max(1, Math.min(120, image.naturalWidth));
        const sampleH = Math.max(1, Math.min(120, image.naturalHeight));
        canvas.width = sampleW;
        canvas.height = sampleH;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(image, 0, 0, sampleW, sampleH);
        const { data } = ctx.getImageData(0, 0, sampleW, sampleH);
        let sum = 0;
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          const alpha = data[i + 3] / 255;
          if (alpha < 0.08) continue;
          sum += relativeLuminance(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255);
          count += 1;
        }
        resolve(count ? sum / count : null);
      } catch {
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = dataUrl;
  });
}

export default function HomePage() {
  const [csvText, setCsvText] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [guests, setGuests] = useState<GuestRecord[]>([]);
  /** The guest list as last imported from a file: lets a re-upload tell manual edits from file changes. */
  const [importedGuests, setImportedGuests] = useState<GuestRecord[]>([]);
  /** A revised file waiting for review before it is merged into the edited list. */
  const [reupload, setReupload] = useState<{
    next: GuestRecord[];
    fileIssues: Array<{ severity: string; message: string; code?: string }>;
  } | null>(null);
  /** Last-minute edits: show one table at a time (null = everyone). */
  const [tableFilter, setTableFilter] = useState<string | null>(null);
  /** The guest whose row is being typed in: it stays in view when their table no longer matches the filter. */
  const [editingGuestId, setEditingGuestId] = useState<string | null>(null);
  const [seatsPerTable, setSeatsPerTable] = useState<number | null>(null);
  const [issues, setIssues] = useState<Array<{ severity: string; message: string; code?: string }>>([]);
  const [error, setError] = useState("");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [loadingExport, setLoadingExport] = useState(false);
  const [exportProgressPct, setExportProgressPct] = useState(0);
  const [exportWarnings, setExportWarnings] = useState<string[]>([]);

  const [theme, setTheme] = useState({ ...defaultThemeSettings });
  const [tablePlan, setTablePlan] = useState({ ...defaultTablePlanSettings });
  const [tablePlanByPerson, setTablePlanByPerson] = useState({ ...defaultTablePlanSettings });
  const [placeCard, setPlaceCard] = useState({ ...defaultPlaceCardSettings });
  const [menuBooklet, setMenuBooklet] = useState({ ...defaultMenuBookletSettings });
  const [floorplan, setFloorplan] = useState({ ...defaultFloorplanSettings });
  const [tableCard, setTableCard] = useState({ ...defaultTableCardSettings });
  const [menuCard, setMenuCard] = useState<MenuCardLayout>(emptyMenuCardLayout);
  const [dishNameOverrides, setDishNameOverrides] = useState<Record<string, DishNameOverride>>({});
  const [dishMenuDuplicateGroups, setDishMenuDuplicateGroups] = useState<
    Array<DishMenuDuplicateGroup & { id: string }>
  >([]);
  const [menuMergePick, setMenuMergePick] = useState<string[]>([]);
  const [normalizeGuestNamesToTitleCase, setNormalizeGuestNamesToTitleCase] = useState(false);
  const [setMenu, setSetMenu] = useState<SetMenu>({ ...emptySetMenu });

  const [selectedDocuments, setSelectedDocuments] = useState<DocumentType[]>(DOCUMENTS.map((doc) => doc.id));
  const [bundleMode, setBundleMode] = useState<"single" | "zip">("zip");
  const [outputFormat, setOutputFormat] = useState<"pdf" | "png">("pdf");

  const [profiles, setProfiles] = useState<ProfileSettings[]>([]);
  const [profileName, setProfileName] = useState("New Profile");
  const [clientLogoLuminance, setClientLogoLuminance] = useState<number | null>(null);
  const [menuLogoLegibilityWarning, setMenuLogoLegibilityWarning] = useState("");

  const [venueLogoLibrary, setVenueLogoLibrary] = useState<{
    loaded: boolean;
    configured: boolean;
    items: Array<{ key: string; label: string; assetUrl: string }>;
  }>({ loaded: false, configured: false, items: [] });
  const [clientLogoLibrary, setClientLogoLibrary] = useState<{
    loaded: boolean;
    configured: boolean;
    items: Array<{ key: string; label: string; assetUrl: string }>;
  }>({ loaded: false, configured: false, items: [] });
  const [selectedClientLogoKey, setSelectedClientLogoKey] = useState<string | null>(null);
  const [selectedVenueLogoKey, setSelectedVenueLogoKey] = useState<string | null>(null);
  const [venueLibraryBusy, setVenueLibraryBusy] = useState(false);
  const [clientLibraryBusy, setClientLibraryBusy] = useState(false);

  const [projectList, setProjectList] = useState<ProjectListItem[]>([]);
  const [projectStorage, setProjectStorage] = useState<"r2" | "local" | "">("");
  const [projectLibraryName, setProjectLibraryName] = useState("");
  const [currentProjectId, setCurrentProjectId] = useState<string | null>(null);
  const [projectBusy, setProjectBusy] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [profileSaveOpen, setProfileSaveOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("branding");
  const [guestFileName, setGuestFileName] = useState("");
  /** Bumped per upload so per-file UI (the column mapping disclosure) starts fresh. */
  const [guestFileVersion, setGuestFileVersion] = useState(0);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [savedBy, setSavedBy] = useState<SavedBy | null>(null);
  const { user, canEdit } = useAccess();

  /** True after user has used Preview and Validate at least once this session (shows mapping + report UI). */
  const [hasAttemptedPreviewValidate, setHasAttemptedPreviewValidate] = useState(false);
  /** True only after a successful preview with parsed guests — unlocks export. */
  const [exportUnlocked, setExportUnlocked] = useState(false);

  const mappingIssues = useMemo(() => getRequiredMappingIssues(mapping), [mapping]);

  const uniqueTableCount = useMemo(
    () => new Set(guests.map((guest) => guest.tableNumber)).size,
    [guests]
  );

  /** Guests as they will print: blank courses filled from the set menu. */
  const effectiveGuests = useMemo(() => applySetMenu(guests, setMenu), [guests, setMenu]);

  /** Renames a dish in any menu merge group (members are the names as they print, i.e. short names). */
  function renameInMergeGroups(from: string, to: string) {
    if (!from || from === to) return;
    setDishMenuDuplicateGroups((previous) =>
      previous.map((group) => {
        if (!group.match.some((member) => member.trim() === from)) return group;
        const match = Array.from(new Set(group.match.map((member) => (member.trim() === from ? to : member))));
        return { ...group, match, canonical: group.canonical.trim() === from ? to : group.canonical };
      })
    );
  }

  // Keep the Dishes tab in step with the guest list, the set menu and last-minute edits.
  // Existing short/long names are kept for any dish that is still present, and follow a dish
  // that is being retyped (one name disappears as another appears) instead of resetting.
  const dishOverridesRef = useRef(dishNameOverrides);
  dishOverridesRef.current = dishNameOverrides;
  useEffect(() => {
    const dishes = Array.from(
      new Set(
        effectiveGuests.flatMap((guest) =>
          [guest.starter, guest.main, guest.dessert].map((value) => value.trim()).filter(Boolean)
        )
      )
    );
    const previous = dishOverridesRef.current;
    const had = (dish: string) => Object.prototype.hasOwnProperty.call(previous, dish);
    const next: Record<string, DishNameOverride> = {};
    dishes.forEach((dish) => {
      next[dish] = had(dish) ? previous[dish] : { shortName: dish, longName: dish };
    });
    const removed = Object.keys(previous).filter((dish) => !dishes.includes(dish));
    const added = dishes.filter((dish) => !had(dish));
    if (removed.length === 1 && added.length === 1) {
      const from = removed[0];
      const to = added[0];
      const old = previous[from];
      const followsOriginal = (value: string) => !value.trim() || value.trim() === from;
      next[to] = {
        shortName: followsOriginal(old.shortName) ? to : old.shortName,
        longName: followsOriginal(old.longName) ? to : old.longName
      };
      const stillUsed = Object.entries(next).some(
        ([original, entry]) => original !== to && (entry.shortName.trim() || original) === (old.shortName.trim() || from)
      );
      if (!stillUsed) renameInMergeGroups(old.shortName.trim() || from, next[to].shortName.trim() || to);
    }
    if (JSON.stringify(previous) !== JSON.stringify(next)) setDishNameOverrides(next);
  }, [effectiveGuests]);

  const uniqueEffectiveDishes = useMemo(() => {
    const set = new Set<string>();
    effectiveGuests.forEach((guest) => {
      (["starter", "main", "dessert"] as const).forEach((field) => {
        const rewritten = rewriteDishWithShortOverride(guest[field], dishNameOverrides).trim();
        if (rewritten) set.add(rewritten);
      });
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [effectiveGuests, dishNameOverrides]);

  useEffect(() => {
    const valid = new Set(uniqueEffectiveDishes);
    // A ticked dish that's since been renamed or removed can't be merged.
    setMenuMergePick((previous) => (previous.every((dish) => valid.has(dish)) ? previous : previous.filter((dish) => valid.has(dish))));
    setDishMenuDuplicateGroups((previous) => {
      const next = previous
        .map((group) => ({
          ...group,
          match: group.match.filter((member) => valid.has(member.trim()))
        }))
        .filter((group) => group.match.length >= 2);
      if (JSON.stringify(previous) === JSON.stringify(next)) return previous;
      return next;
    });
  }, [uniqueEffectiveDishes]);

  useEffect(() => {
    (async () => {
      try {
        const response = await fetch("/api/profiles");
        const payload = await response.json();
        if (payload.profiles) setProfiles(payload.profiles);
      } catch {
        // Profiles are optional; the page works without them.
      }
    })();
  }, []);

  async function refreshProjectList() {
    try {
      const response = await fetch("/api/projects");
      const payload = await response.json();
      if (Array.isArray(payload.projects)) {
        setProjectList(payload.projects);
      }
      if (payload.storage === "r2" || payload.storage === "local") {
        setProjectStorage(payload.storage);
      }
    } catch {
      setProjectList([]);
    }
  }

  useEffect(() => {
    void refreshProjectList();
  }, []);

  async function applyLoadedProject(file: EventProjectFile) {
    setCsvText(file.csvText);
    setHeaders(file.headers);
    setMapping(file.mapping);
    setGuests(file.guests);
    setImportedGuests(file.importedGuests ?? []);
    setSeatsPerTable(file.seatsPerTable ?? null);
    setTableFilter(null);
    setReupload(null);
    setIssues(file.issues);
    setTheme({ ...defaultThemeSettings, ...file.theme });
    setTablePlan({ ...defaultTablePlanSettings, ...file.tablePlan });
    setTablePlanByPerson({
      ...defaultTablePlanSettings,
      ...file.tablePlanByPerson
    });
    setPlaceCard({ ...defaultPlaceCardSettings, ...file.placeCard });
    setMenuBooklet({ ...defaultMenuBookletSettings, ...file.menuBooklet });
    setFloorplan({ ...defaultFloorplanSettings, ...file.floorplan });
    setTableCard({ ...defaultTableCardSettings, ...file.tableCard });
    setMenuCard(file.menuCard ?? emptyMenuCardLayout);
    setDishNameOverrides(file.dishNameOverrides ?? {});
    setDishMenuDuplicateGroups(file.dishMenuDuplicateGroups ?? []);
    setMenuMergePick([]);
    setNormalizeGuestNamesToTitleCase(file.normalizeGuestNamesToTitleCase ?? false);
    setSetMenu({ ...emptySetMenu, ...file.setMenu });
    const nextSelected = file.selectedDocuments?.filter((doc) => doc !== "floorplan") ?? [];
    setSelectedDocuments(nextSelected.length ? nextSelected : DOCUMENTS.map((doc) => doc.id));
    setBundleMode(file.bundleMode === "single" ? "single" : "zip");
    setProfileName(file.profileName ?? "New Profile");
    setSelectedVenueLogoKey(file.selectedVenueLogoKey ?? null);
    setSelectedClientLogoKey(file.selectedClientLogoKey ?? null);
    setCurrentProjectId(file.id);
    setProjectLibraryName(file.name);
    setSavedAt(file.savedAt ?? null);
    setSavedBy(file.savedBy ?? null);
    markCleanSoon();
    setGuestFileName("");
    setGuestFileVersion((version) => version + 1);
    setError("");
    setExportWarnings([]);
    // The saved guest list already includes last-minute edits, so export straight away —
    // re-running Preview would rebuild guests from the raw CSV and discard those edits.
    const hasGuests = file.guests.length > 0;
    setHasAttemptedPreviewValidate(hasGuests);
    setExportUnlocked(hasGuests);
    setClientLogoLuminance(null);
    // Projects saved with a library key store only the key; fetch the image for preview/legibility checks.
    if (file.selectedClientLogoKey && !file.theme.clientLogoDataUrl) {
      void applyLogoFromLibrary(
        { key: file.selectedClientLogoKey, assetUrl: logoAssetUrl("client", file.selectedClientLogoKey) },
        "clientLogoDataUrl"
      );
    } else if (file.theme.clientLogoDataUrl) {
      const luma = await estimateLogoLuminance(file.theme.clientLogoDataUrl);
      setClientLogoLuminance(luma);
    }
    if (file.selectedVenueLogoKey && !file.theme.venueLogoDataUrl) {
      void applyLogoFromLibrary(
        { key: file.selectedVenueLogoKey, assetUrl: logoAssetUrl("venue", file.selectedVenueLogoKey) },
        "venueLogoDataUrl"
      );
    }
    void refreshVenueLogoLibrary();
  }

  async function saveProjectToLibrary() {
    const name =
      projectLibraryName.trim() || theme.eventName.trim() || "Untitled project";
    setProjectBusy(true);
    setError("");
    try {
      const payload = {
        id: currentProjectId,
        name,
        csvText,
        headers,
        mapping,
        guests,
        importedGuests,
        seatsPerTable,
        issues,
        theme: themeForRequest(theme, selectedClientLogoKey, selectedVenueLogoKey),
        tablePlan,
        tablePlanByPerson,
        placeCard,
        menuBooklet,
        floorplan,
        tableCard,
        menuCard,
        dishNameOverrides,
        dishMenuDuplicateGroups,
        normalizeGuestNamesToTitleCase,
        setMenu,
        selectedDocuments,
        bundleMode,
        profileName,
        selectedVenueLogoKey,
        selectedClientLogoKey
      };
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!response.ok) throw new Error(await readResponseError(response, "Save failed."));
      const data = await response.json();
      setCurrentProjectId(data.id);
      // Exactly what was sent is what's saved: anything changed since then still counts as unsaved.
      setProjectLibraryName((typed) => (typed === projectLibraryName ? name : typed));
      cleanUntilRef.current = 0;
      cleanRef.current = { settings: settingsSnapshot, guests, csvText, name };
      setCleanTick((tick) => tick + 1);
      setSavedAt(typeof data.savedAt === "string" ? data.savedAt : new Date().toISOString());
      setSavedBy(user ? { id: user.id, name: user.name } : null);
      await eventLink.saved(data.id as string, name);
      await refreshProjectList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setProjectBusy(false);
    }
  }

  async function loadSelectedProject(id: string) {
    if (dirty && !window.confirm("You have unsaved changes. Open another project anyway?")) return;
    setProjectBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(id)}`);
      if (!response.ok) throw new Error(await readResponseError(response, "Load failed."));
      const data = await response.json();
      eventLink.setPending(null);
      await applyLoadedProject(data.project as EventProjectFile);
      setProjectsOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Load failed.");
    } finally {
      setProjectBusy(false);
    }
  }

  /** A fresh page is a fresh project: every setting goes back to its default. */
  function startNewProject() {
    if (dirty && !window.confirm("You have unsaved changes. Start a new project anyway?")) return;
    leavingRef.current = true;
    window.location.assign("/banqueting");
  }

  async function deleteSelectedProject(id: string, name: string) {
    if (!window.confirm(`Delete the saved project “${name}”? This can't be undone.`)) return;
    setProjectBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok) throw new Error(await readResponseError(response, "Delete failed."));
      if (currentProjectId === id) {
        setCurrentProjectId(null);
        setSavedAt(null);
        // What's on screen is now the only copy, so it counts as unsaved.
        cleanUntilRef.current = 0;
        if (cleanRef.current) cleanRef.current = { ...cleanRef.current, settings: "" };
        setCleanTick((tick) => tick + 1);
      }
      await refreshProjectList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setProjectBusy(false);
    }
  }

  async function refreshVenueLogoLibrary() {
    setVenueLibraryBusy(true);
    try {
      const response = await fetch("/api/logos/venue");
      const payload = await response.json();
      setVenueLogoLibrary({
        loaded: true,
        configured: Boolean(payload.configured),
        items: Array.isArray(payload.items) ? payload.items : []
      });
    } catch {
      setVenueLogoLibrary({ loaded: true, configured: false, items: [] });
    } finally {
      setVenueLibraryBusy(false);
    }
  }

  async function refreshClientLogoLibrary() {
    setClientLibraryBusy(true);
    try {
      const response = await fetch("/api/logos/client");
      const payload = await response.json();
      setClientLogoLibrary({
        loaded: true,
        configured: Boolean(payload.configured),
        items: Array.isArray(payload.items) ? payload.items : []
      });
    } catch {
      setClientLogoLibrary({ loaded: true, configured: false, items: [] });
    } finally {
      setClientLibraryBusy(false);
    }
  }

  useEffect(() => {
    void Promise.all([refreshVenueLogoLibrary(), refreshClientLogoLibrary()]);
  }, []);

  async function applyLogoFromLibrary(
    item: { assetUrl: string; key: string },
    field: "venueLogoDataUrl" | "clientLogoDataUrl"
  ) {
    setError("");
    try {
      const response = await fetch(item.assetUrl);
      if (!response.ok) throw new Error("Could not load that logo from storage.");
      const blob = await response.blob();
      const dataUrl = await blobToDataUrl(blob);
      setTheme((previous) => ({ ...previous, [field]: dataUrl }));
      if (field === "venueLogoDataUrl") {
        setSelectedVenueLogoKey(item.key);
      } else {
        setSelectedClientLogoKey(item.key);
        const luma = await estimateLogoLuminance(dataUrl);
        setClientLogoLuminance(luma);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply logo.");
    }
  }

  useEffect(() => {
    if (clientLogoLuminance == null || !theme.clientLogoDataUrl) {
      setMenuLogoLegibilityWarning("");
      return;
    }
    const { r, g, b } = hexToRgb01(theme.primaryColor);
    const bgLuma = relativeLuminance(r, g, b);
    const lighter = Math.max(bgLuma, clientLogoLuminance);
    const darker = Math.min(bgLuma, clientLogoLuminance);
    const contrast = (lighter + 0.05) / (darker + 0.05);
    if (contrast < 2.2) {
      setMenuLogoLegibilityWarning(
        "Client logo appears close in brightness to the menu front background. Consider a lighter/darker variant for better legibility."
      );
    } else {
      setMenuLogoLegibilityWarning("");
    }
  }, [clientLogoLuminance, theme.clientLogoDataUrl, theme.primaryColor]);

  async function handleGuestDataFile(file: File) {
    setError("");
    try {
      const text = isExcelFile(file) ? await excelFileToCsvText(file) : await readTextFile(file);
      // Parse before touching state so a broken file doesn't half-replace the current one.
      const parsed = parseCsv(text);
      setHasAttemptedPreviewValidate(false);
      setExportUnlocked(false);
      // Guests already on the page stay: checking the new file compares it with them and
      // offers a review, so edits made by hand aren't thrown away by a revised list.
      setExportWarnings([]);
      setGuestFileVersion((version) => version + 1);
      setCsvText(text);
      setGuestFileName(file.name);
      setHeaders(parsed.headers);
      setMapping(autoDetectMapping(parsed.headers));
    } catch (readError) {
      setError(readError instanceof Error ? readError.message : "Could not read that file.");
    }
  }

  async function runPreview() {
    if (!csvText) {
      setHasAttemptedPreviewValidate(true);
      setError("Upload a guest list file first (CSV or Excel).");
      return;
    }
    if (mappingIssues.length) {
      setHasAttemptedPreviewValidate(true);
      setError(mappingIssues.join(" "));
      return;
    }
    setLoadingPreview(true);
    setError("");
    try {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "preview", csvText, mapping })
      });
      if (!response.ok) throw new Error(await readResponseError(response, "Failed to preview"));
      const payload = await response.json();
      const nextGuests: GuestRecord[] = payload.guests ?? [];
      const fileIssues: Array<{ severity: string; message: string; code?: string }> = payload.validation?.issues ?? [];
      if (guests.length === 0) {
        // First import: the file is the guest list.
        setGuests(nextGuests);
        setImportedGuests(nextGuests);
        setIssues(fileIssues);
        setExportUnlocked(nextGuests.length > 0);
        return;
      }
      // There is already a list (possibly edited by hand): merge rather than replace.
      const baseline = importedGuests.length ? importedGuests : guests;
      if (planReupload(baseline, guests, nextGuests).unchanged) {
        // Nothing in the file changed, so every manual edit simply stays.
        if (!importedGuests.length) setImportedGuests(guests);
        setIssues(issuesAfterEdits(guests, fileIssues));
        setExportUnlocked(true);
        return;
      }
      setReupload({ next: nextGuests, fileIssues });
    } catch (previewError) {
      setExportUnlocked(false);
      setError(previewError instanceof Error ? previewError.message : "Preview failed.");
    } finally {
      setHasAttemptedPreviewValidate(true);
      setLoadingPreview(false);
    }
  }

  /** File-level notices (skipped / uneven rows) plus a fresh check of the guests as they stand now. */
  function issuesAfterEdits(
    list: GuestRecord[],
    fileIssues: Array<{ severity: string; message: string; code?: string }>
  ): Array<{ severity: string; message: string; code?: string }> {
    const requiredCourses = (["starter", "main", "dessert"] as const).filter((course) => Boolean(mapping[course]));
    const recheck = validateGuests(
      applySetMenu(list, setMenu).map((guest) => ({ ...guest, tableNumber: guest.tableNumber.trim(), name: guest.name.trim() })),
      { requiredCourses }
    );
    return [
      ...fileIssues.filter((issue) => issue.code === "skipped_row" || issue.code === "ragged_row"),
      ...recheck.issues
    ];
  }

  function addGuest() {
    // New guests join the table being viewed, or the last guest's table.
    const table = activeTableFilter ?? guests[guests.length - 1]?.tableNumber ?? "";
    setGuests((previous) => [
      ...previous,
      {
        id: `added-${crypto.randomUUID()}`,
        tableNumber: table,
        name: "",
        starter: "",
        main: "",
        dessert: "",
        dietaryOriginal: "",
        dietaryNormalized: []
      }
    ]);
  }

  function removeGuest(id: string) {
    const guest = guests.find((entry) => entry.id === id);
    if (!guest) return;
    if (guest.name.trim() && !window.confirm(`Remove ${guest.name.trim()} from the guest list?`)) return;
    setGuests((previous) => previous.filter((entry) => entry.id !== id));
  }

  async function saveCurrentProfile() {
    const name = profileName.trim();
    if (!name) {
      setError("Enter a profile name first.");
      return;
    }
    // Saving under an existing name updates that profile; otherwise mint a fresh id so
    // names that slug to the same string (e.g. non-Latin names) cannot overwrite each other.
    const existing = profiles.find((entry) => entry.name.trim().toLowerCase() === name.toLowerCase());
    const id = existing?.id ?? crypto.randomUUID();
    const profile: ProfileSettings = {
      id,
      name,
      // Profiles hold reusable branding + print settings only; event details and logos stay with the event.
      theme: {
        ...defaultThemeSettings,
        primaryColor: theme.primaryColor,
        accentColor: theme.accentColor,
        textColor: theme.textColor
      },
      tablePlan,
      tablePlanByPerson,
      placeCard,
      menuBooklet,
      floorplan
    };
    try {
      const response = await fetch("/api/profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profile)
      });
      if (!response.ok) {
        setError(await readResponseError(response, "Could not save profile."));
        return;
      }
    } catch {
      setError("Could not save profile — check your connection and try again.");
      return;
    }
    setError("");
    setProfileSaveOpen(false);
    setProfiles((previous) => {
      const withoutExisting = previous.filter((entry) => entry.id !== id);
      return [...withoutExisting, profile].sort((a, b) => a.name.localeCompare(b.name));
    });
  }

  function applyProfile(profileId: string) {
    const found = profiles.find((profile) => profile.id === profileId);
    if (!found) return;
    // Only branding colours come from the profile — keep this event's name, date and logos.
    setTheme((previous) => ({
      ...previous,
      primaryColor: found.theme.primaryColor,
      accentColor: found.theme.accentColor,
      textColor: found.theme.textColor
    }));
    // Older profiles can lack newer settings, so fill the gaps from the defaults.
    setTablePlan({ ...defaultTablePlanSettings, ...found.tablePlan });
    setTablePlanByPerson({ ...defaultTablePlanSettings, ...(found.tablePlanByPerson ?? found.tablePlan) });
    setPlaceCard({ ...defaultPlaceCardSettings, ...found.placeCard });
    setMenuBooklet({ ...defaultMenuBookletSettings, ...found.menuBooklet });
    setFloorplan({ ...defaultFloorplanSettings, ...found.floorplan });
    setProfileName(found.name);
  }

  function addMenuDuplicateGroup() {
    if (menuMergePick.length < 2) {
      setError("Tick at least two dishes to merge onto one menu line.");
      return;
    }
    const match = [...menuMergePick];
    const used = new Set<string>();
    dishMenuDuplicateGroups.forEach((group) => {
      group.match.forEach((member) => used.add(member.trim()));
    });
    const clash = match.find((member) => used.has(member.trim()));
    if (clash) {
      setError(
        `“${clash}” is already in a merge group. Remove that group first, or leave it out of this selection.`
      );
      return;
    }
    const canonical = [...match].sort((a, b) => a.localeCompare(b))[0];
    setDishMenuDuplicateGroups((previous) => [
      ...previous,
      { id: crypto.randomUUID(), canonical, match }
    ]);
    setMenuMergePick([]);
    setError("");
  }

  /** The /api/generate request for the current guest list and settings. */
  const buildGenerateBody = (documents: DocumentType[], requestedBundleMode: "single" | "zip") => ({
    mode: "generate",
    guests: effectiveGuests,
    request: {
      documents,
      bundleMode: requestedBundleMode,
      theme: themeForRequest(theme, selectedClientLogoKey, selectedVenueLogoKey),
      clientLogoKey: selectedClientLogoKey,
      venueLogoKey: selectedVenueLogoKey,
      tablePlan,
      tablePlanByPerson,
      placeCard,
      menuBooklet,
      floorplan,
      tableCard,
      menuCard,
      dishNameOverrides,
      dishMenuDuplicateGroups: dishMenuDuplicateGroups.map(({ canonical, match }) => ({
        canonical,
        match
      })),
      normalizeGuestNamesToTitleCase
    }
  });

  async function exportDocuments() {
    if (!guests.length) {
      setError("Run preview and validation before export.");
      return;
    }
    if (!selectedDocuments.length) {
      setError("Select at least one output document.");
      return;
    }
    if (outputFormat === "pdf" && bundleMode === "single" && selectedDocuments.length !== 1) {
      setError("Single-file mode requires exactly one selected document.");
      return;
    }
    // Last-minute edits bypass the original preview validation, so re-check before printing.
    const requiredCourses = (["starter", "main", "dessert"] as const).filter((course) => Boolean(mapping[course]));
    const recheck = validateGuests(
      effectiveGuests.map((guest) => ({ ...guest, tableNumber: guest.tableNumber.trim(), name: guest.name.trim() })),
      { requiredCourses }
    );
    // Rows skipped on import aren't in the guest list any more, so carry their warnings over.
    setIssues((previous) => [
      ...previous.filter((issue) => issue.code === "skipped_row" || issue.code === "ragged_row"),
      ...recheck.issues
    ]);
    setHasAttemptedPreviewValidate(true);
    const blocking = recheck.issues.filter((issue) => issue.severity === "error");
    if (blocking.length) {
      setError(
        `Fix ${blocking.length} guest list error${blocking.length === 1 ? "" : "s"} before exporting (see Validation report): ${blocking[0].message}`
      );
      return;
    }
    setExportWarnings([]);

    setLoadingExport(true);
    setExportProgressPct(4);
    setError("");
    const includesPlaceCards = selectedDocuments.includes("placeCards");
    const hasClientLogo = Boolean(theme.clientLogoDataUrl);
    const progressCap = includesPlaceCards && hasClientLogo ? 92 : 96;
    const progressStepMs = includesPlaceCards && hasClientLogo ? 420 : 220;
    const progressTimer = window.setInterval(() => {
      setExportProgressPct((previous) => {
        if (previous >= progressCap) return previous;
        const delta = Math.max(1, Math.ceil((progressCap - previous) * 0.08));
        return Math.min(progressCap, previous + delta);
      });
    }, progressStepMs);
    const fetchGeneratedPdf = async (documentType: DocumentType): Promise<Blob> => {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildGenerateBody([documentType], "single"))
      });
      if (!response.ok) throw new Error(await readResponseError(response, "Export failed."));
      const warnings = readGenerationWarnings(response);
      if (warnings.length) setExportWarnings((previous) => Array.from(new Set([...previous, ...warnings])));
      return response.blob();
    };

    try {
      if (outputFormat === "png") {
        const pdfs = await Promise.all(
          selectedDocuments.map(async (documentType) => ({
            blob: await fetchGeneratedPdf(documentType),
            baseName: DOCUMENT_IMAGE_BASENAMES[documentType]
          }))
        );
        window.clearInterval(progressTimer);
        setExportProgressPct(100);
        if (pdfs.length === 1) {
          await downloadPdfBlobAsPngs(pdfs[0].blob, `${exportBaseName(theme.eventName)}-${pdfs[0].baseName}`);
        } else {
          await downloadPdfBlobsAsPngZip(pdfs, `${exportBaseName(theme.eventName)}-png.zip`);
        }
        return;
      }

      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildGenerateBody(selectedDocuments, bundleMode))
      });

      if (!response.ok) throw new Error(await readResponseError(response, "Export failed."));
      setExportWarnings(readGenerationWarnings(response));

      const blob = await response.blob();
      window.clearInterval(progressTimer);
      setExportProgressPct(100);
      const disposition = response.headers.get("Content-Disposition") ?? "";
      const match = disposition.match(/filename="(.+)"/);
      const filename = match?.[1] ?? (bundleMode === "single" ? "document.pdf" : "documents.zip");
      downloadBlob(blob, filename);
    } catch (exportError) {
      window.clearInterval(progressTimer);
      setError(exportError instanceof Error ? exportError.message : "Export failed.");
    } finally {
      window.clearInterval(progressTimer);
      setLoadingExport(false);
      window.setTimeout(() => setExportProgressPct(0), 800);
    }
  }

  /** The kitchen summary numbers as a spreadsheet, using the same short dish names as the PDFs. */
  function downloadKitchenCsv() {
    const model = buildEventModel(
      applyDishShortOverridesToGuests(
        effectiveGuests.map((guest) => ({
          ...guest,
          tableNumber: guest.tableNumber.trim(),
          name: normalizeGuestNamesToTitleCase ? toTitleCaseName(guest.name) : guest.name.trim()
        })),
        dishNameOverrides
      )
    );
    const csv = Papa.unparse(kitchenSummaryToRows(buildKitchenSummary(model)));
    // The BOM makes Excel read accented names correctly.
    downloadBlob(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }), `${exportBaseName(theme.eventName)}-kitchen-summary.csv`);
  }

  function updateGuest(index: number, patch: Partial<GuestRecord>) {
    setGuests((previous) => {
      const next = previous.slice();
      next[index] = { ...next[index], ...patch };
      return next;
    });
  }

  /** The name in the box being edited, as it was when editing started. */
  const nameBeforeEditRef = useRef("");
  /** A surname from the file that's been corrected out of the name would still print, so forget it. */
  function dropOldSurname(index: number) {
    const guest = guests[index];
    const surname = guest?.lastName?.trim().toLowerCase();
    if (!surname) return;
    const had = (name: string) => name.toLowerCase().includes(surname);
    if (had(nameBeforeEditRef.current) && !had(guest.name)) updateGuest(index, { lastName: undefined });
  }

  /* ---------- unsaved-changes tracking ---------- */

  /** Everything a save would store, apart from the two big values compared by reference below. */
  const settingsSnapshot = useMemo(
    () =>
      JSON.stringify({
        mapping,
        theme: themeForRequest(theme, selectedClientLogoKey, selectedVenueLogoKey),
        tablePlan,
        tablePlanByPerson,
        placeCard,
        menuBooklet,
        tableCard,
        menuCard,
        dishNameOverrides,
        dishMenuDuplicateGroups,
        normalizeGuestNamesToTitleCase,
        setMenu,
        selectedDocuments,
        bundleMode,
        selectedVenueLogoKey,
        selectedClientLogoKey,
        floorplan,
        seatsPerTable
      }),
    [
      mapping,
      theme,
      tablePlan,
      tablePlanByPerson,
      placeCard,
      menuBooklet,
      tableCard,
      menuCard,
      dishNameOverrides,
      dishMenuDuplicateGroups,
      normalizeGuestNamesToTitleCase,
      setMenu,
      selectedDocuments,
      bundleMode,
      selectedVenueLogoKey,
      selectedClientLogoKey,
      floorplan,
      seatsPerTable
    ]
  );
  /** The version last saved or opened. */
  const cleanRef = useRef<{ settings: string; guests: GuestRecord[]; csvText: string; name: string } | null>(null);
  /**
   * After a load, follow-up effects (dish list sync, fetching the logos) settle for a moment before
   * changes count as edits. The first click or key press ends that early: from then on they're the user's.
   */
  const cleanUntilRef = useRef(Date.now() + 800);
  const [, setCleanTick] = useState(0);
  const [cleanEpoch, setCleanEpoch] = useState(0);
  function markCleanSoon() {
    cleanUntilRef.current = Date.now() + 800;
    cleanRef.current = null;
    setCleanEpoch((epoch) => epoch + 1);
  }
  useEffect(() => {
    const endSettling = () => {
      cleanUntilRef.current = 0;
    };
    const events = ["pointerdown", "keydown", "beforeinput", "input", "change", "drop"] as const;
    // On the window in the capture phase, so this runs before the edit itself is applied.
    events.forEach((name) => window.addEventListener(name, endSettling, true));
    return () => events.forEach((name) => window.removeEventListener(name, endSettling, true));
  }, []);
  useEffect(() => {
    if (cleanRef.current && Date.now() >= cleanUntilRef.current) return;
    cleanRef.current = { settings: settingsSnapshot, guests, csvText, name: projectLibraryName };
    setCleanTick((tick) => tick + 1);
  }, [settingsSnapshot, guests, csvText, projectLibraryName, cleanEpoch]);
  const clean = cleanRef.current;
  const dirty = Boolean(
    clean && (clean.settings !== settingsSnapshot ||
        clean.guests !== guests ||
        clean.csvText !== csvText ||
        clean.name.trim() !== projectLibraryName.trim())
  );

  /** Leaving has already been agreed to, so the browser needn't ask as well. */
  const leavingRef = useRef(false);
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (leavingRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);
  // Links out of the page (the sidebar) ask too: the browser's warning only covers reloading or closing the tab.
  useLeaveGuard(dirty, "You have unsaved changes. Leave this page without saving them?");

  const eventLink = useEventLink("banqueting", currentProjectId, {
    open: loadSelectedProject,
    start: async (event) => {
      const venue = event.venueId ? await fetchVenue(event.venueId).catch(() => null) : null;
      setProjectLibraryName(event.name);
      setTheme((previous) => ({
        ...previous,
        eventName: event.name,
        eventDate: eventDateText(event),
        ...(event.clientName ? { clientName: event.clientName } : {})
      }));
      const logos = [
        { kind: "venue", key: venue?.logoKey, field: "venueLogoDataUrl" },
        { kind: "client", key: event.clientLogoKey, field: "clientLogoDataUrl" }
      ] as const;
      await Promise.all(
        logos.map(({ kind, key, field }) => (key ? applyLogoFromLibrary({ key, assetUrl: logoAssetUrl(kind, key) }, field) : undefined))
      );
      // The event's details are where this project starts, not a change to it.
      if (cleanUntilRef.current) markCleanSoon();
    }
  });

  /** Each course's dishes as they will be listed on the menu card, in their current order. */
  const menuCourses = useMemo(() => {
    const longNames = augmentMenuLongNamesForDuplicateGroups(
      resolveMenuLongNames(dishNameOverrides).byShort,
      dishMenuDuplicateGroups,
      dishNameOverrides
    );
    const forCourse = (course: "starter" | "main" | "dessert") => ({
      dishes: menuDishKeysForCourse(
        effectiveGuests.map((guest) => rewriteDishWithShortOverride(guest[course], dishNameOverrides)),
        dishMenuDuplicateGroups,
        menuCard.order[course]
      ).map((dish) => ({ id: dish, label: longNames[dish]?.trim() || dish }))
    });
    return { starter: forCourse("starter"), main: forCourse("main"), dessert: forCourse("dessert") };
  }, [effectiveGuests, dishNameOverrides, dishMenuDuplicateGroups, menuCard.order]);

  /** The live preview appears once there is a checked guest list to draw. */
  const showPreview = exportUnlocked && guests.length > 0;
  /** Guests per table, in print order, for the headcount strip. */
  const tableCounts = useMemo(() => {
    const counts = new Map<string, number>();
    guests.forEach((guest) => {
      const table = guest.tableNumber.trim();
      counts.set(table, (counts.get(table) ?? 0) + 1);
    });
    return Array.from(counts.entries()).sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : compareTables(a, b)));
  }, [guests]);
  const activeTableFilter = tableFilter !== null && tableCounts.some(([table]) => table === tableFilter) ? tableFilter : null;
  const overfullTables = seatsPerTable ? tableCounts.filter(([, count]) => count > seatsPerTable).length : 0;
  const sortBySurname = tablePlanByPerson.sortBy === "surname" && selectedDocuments.includes("tablePlanByPerson");
  const columns = canonicalColumns();
  const mappedCount = columns.filter((column) => Boolean(mapping[column])).length;
  const errorCount = issues.filter((issue) => issue.severity === "error").length;
  const warningCount = issues.length - errorCount;
  const logoLibraryReady =
    venueLogoLibrary.loaded && venueLogoLibrary.configured && clientLogoLibrary.loaded && clientLogoLibrary.configured;
  const logoLibraryMissing =
    (venueLogoLibrary.loaded && !venueLogoLibrary.configured) || (clientLogoLibrary.loaded && !clientLogoLibrary.configured);
  const dishCount = Object.keys(dishNameOverrides).length;
  const mergedDishes = new Set(dishMenuDuplicateGroups.flatMap((group) => group.match.map((member) => member.trim())));
  const setMenuCourseCount = (["starter", "main", "dessert"] as const).filter((course) => setMenu[course].trim()).length;
  const singleFileBlocked = outputFormat === "pdf" && bundleMode === "single" && selectedDocuments.length !== 1;

  const guestColumns: Array<{ key: "name" | "tableNumber" | "starter" | "main" | "dessert"; label: string }> = [
    { key: "name", label: "Name" },
    { key: "tableNumber", label: "Table" },
    { key: "starter", label: "Starter" },
    { key: "main", label: "Main" },
    { key: "dessert", label: "Dessert" }
  ];

  return (
    <main className={showPreview ? "page page--with-preview" : "page"}>
      <PageHeader
        title="Banqueting documents"
        description="Upload a guest list, check it, then print table plans, place cards, menus and service plans."
        actions={
          <>
            {canEdit ? (
              <>
                <input
                  className="header-input"
                  value={projectLibraryName}
                  onChange={(event) => setProjectLibraryName(event.target.value)}
                  placeholder="Project name"
                  aria-label="Project name"
                />
                <button type="button" disabled={projectBusy} onClick={() => void saveProjectToLibrary()}>
                  <Save size={15} aria-hidden />
                  {projectBusy ? "Saving…" : "Save"}
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={() => {
                void refreshProjectList();
                setProjectsOpen(true);
              }}
            >
              <FolderOpen size={15} aria-hidden />
              Open
            </button>
            <button
              type="button"
              className="icon-btn icon-btn--bordered"
              disabled={projectBusy}
              onClick={startNewProject}
              aria-label="New project"
              title="New project"
            >
              <FilePlus size={16} />
            </button>
          </>
        }
      />
      {!currentProjectId && dirty && canEdit ? <p className="text-muted header-note">Unsaved changes — not saved as a project yet.</p> : null}
      {currentProjectId ? (
        <p className="text-muted header-note">
          {dirty && canEdit
            ? "Unsaved changes. "
            : savedAt
              ? `Saved ${savedLabel(savedAt, savedBy)}. `
              : ""}
          {canEdit ? <>Saving updates the open project.{" "}
          <button
            type="button"
            className="text-button"
            disabled={projectBusy}
            onClick={() => {
              setCurrentProjectId(null);
              setSavedAt(null);
              setError("");
            }}
          >
            Save as a new project instead
          </button></> : null}
        </p>
      ) : null}

      <EventBar
        link={eventLink}
        docName={projectLibraryName.trim() || theme.eventName.trim() || "Untitled project"}
        details={() => ({
          name: theme.eventName.trim() || projectLibraryName.trim(),
          date: parseWrittenDate(theme.eventDate ?? ""),
          dateText: theme.eventDate,
          clientName: theme.clientName,
          clientLogoKey: selectedClientLogoKey
        })}
      />

      {projectsOpen ? (
        <Modal title="Saved projects" onClose={() => setProjectsOpen(false)}>
          <p className="text-muted" style={{ marginTop: 0 }}>
            A project holds the whole workspace: guest list and edits, branding, logos, print settings and dish names.
          </p>
          {projectStorage === "local" ? (
            <Callout tone="warning">
              R2 isn&apos;t configured — projects are stored on this server in <code>data/projects/</code>.
            </Callout>
          ) : null}
          {projectList.length === 0 ? (
            <p className="text-muted">No saved projects yet.</p>
          ) : (
            <ul className="list">
              {projectList.map((item) => (
                <li key={item.id} className={item.id === currentProjectId ? "list-item list-item--active" : "list-item"}>
                  <div className="list-item-main">
                    <button
                      type="button"
                      className="list-item-title"
                      disabled={projectBusy}
                      onClick={() => void loadSelectedProject(item.id)}
                    >
                      {item.name}
                    </button>
                    <span className="list-item-meta">
                      {item.eventName ? `${item.eventName} · ` : ""}
                      {savedLabel(item.savedAt, item.savedBy)}
                    </span>
                  </div>
                  <button type="button" className="btn-sm" disabled={projectBusy} onClick={() => void loadSelectedProject(item.id)}>
                    Open
                  </button>
                  {canEdit ? (
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm btn-danger"
                      aria-label={`Delete ${item.name}`}
                      disabled={projectBusy}
                      onClick={() => void deleteSelectedProject(item.id, item.name)}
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

      <div className={showPreview ? "banq-layout banq-layout--preview" : "banq-layout"}>
      <div className="banq-main">
      {/* 1 — Guest list */}
      <Section step={1} title="Guest list" description="CSV or Excel. Excel workbooks use the first sheet only.">
        <div className="stack">
          <div className="form-grid">
            <Field label="Event name">
              <input
                value={theme.eventName}
                onChange={(event) => setTheme((previous) => ({ ...previous, eventName: event.target.value }))}
                placeholder="Smith Wedding 2026"
              />
            </Field>
            <Field label="Event date">
              <input
                value={theme.eventDate ?? ""}
                onChange={(event) => setTheme((previous) => ({ ...previous, eventDate: event.target.value }))}
                placeholder="Thursday 9th April 2026"
              />
            </Field>
            <Field
              label={
                <>
                  Place card subtitle <span className="optional">(optional)</span>
                </>
              }
              hint="A short line printed under each guest's name on place cards."
              className="span-all"
            >
              <input
                value={theme.eventSubtitle ?? ""}
                maxLength={200}
                onChange={(event) => setTheme((previous) => ({ ...previous, eventSubtitle: event.target.value }))}
              />
            </Field>
          </div>

          <Dropzone
            accept=".csv,.xlsx,.xls,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onFile={(file) => void handleGuestDataFile(file)}
            icon={<FileSpreadsheet size={20} aria-hidden />}
            title={guestFileName ? guestFileName : headers.length ? "Guest list loaded" : "Choose a guest list file"}
            subtitle={
              headers.length
                ? `${headers.length} columns found · click or drop to replace`
                : "Click to browse, or drop a .csv / .xlsx file here"
            }
          />

          {headers.length > 0 ? (
            <Disclosure
              key={guestFileVersion}
              label={
                <>
                  Column mapping{" "}
                  <span className={mappingIssues.length ? "badge badge--warning" : "badge badge--success"}>
                    {mappedCount} of {columns.length} mapped
                  </span>
                </>
              }
              defaultOpen={mappingIssues.length > 0}
            >
              <div className="form-grid form-grid--3">
                {columns.map((column) => (
                  <Field key={column} label={COLUMN_LABELS[column] ?? column}>
                    <select
                      value={mapping[column] ?? ""}
                      onChange={(event) => {
                        const value = event.target.value || undefined;
                        setMapping((previous) => ({ ...previous, [column]: value }));
                      }}
                    >
                      <option value="">Not mapped</option>
                      {headers.map((header) => (
                        <option key={`${column}-${header}`} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                  </Field>
                ))}
              </div>
            </Disclosure>
          ) : null}

          {hasAttemptedPreviewValidate && mappingIssues.length > 0 ? (
            <Callout tone="warning">
              <ul>
                {mappingIssues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            </Callout>
          ) : null}

          {logoLibraryReady ? (
            <div>
              <h3 className="subhead">Logos</h3>
              <div className="form-grid">
                <LogoPicker
                  title="Client logo"
                  items={clientLogoLibrary.items}
                  value={selectedClientLogoKey ?? ""}
                  onChange={(key) => {
                    if (!key) {
                      setSelectedClientLogoKey(null);
                      setTheme((previous) => ({ ...previous, clientLogoDataUrl: undefined }));
                      setClientLogoLuminance(null);
                      return;
                    }
                    const item = clientLogoLibrary.items.find((entry) => entry.key === key);
                    if (item) void applyLogoFromLibrary(item, "clientLogoDataUrl");
                  }}
                  emptyOption={{ label: "No client logo", value: "" }}
                  disabled={clientLibraryBusy}
                />
                <LogoPicker
                  title="Venue logo"
                  items={venueLogoLibrary.items}
                  value={selectedVenueLogoKey ?? ""}
                  onChange={(key) => {
                    if (!key) {
                      setSelectedVenueLogoKey(null);
                      setTheme((previous) => ({ ...previous, venueLogoDataUrl: undefined }));
                      return;
                    }
                    const item = venueLogoLibrary.items.find((entry) => entry.key === key);
                    if (item) void applyLogoFromLibrary(item, "venueLogoDataUrl");
                  }}
                  emptyOption={{ label: "No venue logo", value: "" }}
                  disabled={venueLibraryBusy}
                />
              </div>
            </div>
          ) : null}
          {logoLibraryMissing ? (
            <Callout tone="warning">
              R2 isn&apos;t configured — profiles are stored in <code>data/profiles</code> and the logo library is
              disabled. See <code>.env.example</code>.
            </Callout>
          ) : null}
          {menuLogoLegibilityWarning ? <Callout tone="warning">{menuLogoLegibilityWarning}</Callout> : null}
        </div>
        <div className="card-foot card-foot--inset">
          <button type="button" className="btn-primary" disabled={loadingPreview} onClick={runPreview}>
            {loadingPreview ? "Checking…" : exportUnlocked ? "Re-check guest list" : "Check guest list"}
          </button>
        </div>
      </Section>

      {/* 2 — Review */}
      <Section
        step={2}
        title="Review guests"
        description={
          hasAttemptedPreviewValidate && (guests.length || issues.length)
            ? undefined
            : "Check the guest list above to see any problems and make last-minute edits."
        }
      >
        {hasAttemptedPreviewValidate && (guests.length || issues.length) ? (
          <div className="stack">
            <div className="row">
              <span className="badge">
                {guests.length} guest{guests.length === 1 ? "" : "s"}
              </span>
              <span className="badge">
                {uniqueTableCount} table{uniqueTableCount === 1 ? "" : "s"}
              </span>
              {errorCount ? (
                <span className="badge badge--danger">
                  {errorCount} error{errorCount === 1 ? "" : "s"}
                </span>
              ) : null}
              {warningCount ? (
                <span className="badge badge--warning">
                  {warningCount} warning{warningCount === 1 ? "" : "s"}
                </span>
              ) : null}
              {!issues.length ? <span className="badge badge--success">No problems found</span> : null}
            </div>
            {issues.length > 0 ? (
              <ul className="issue-list issue-list--scroll">
                {issues.map((issue, index) => (
                  <li key={`${issue.message}-${index}`}>
                    <span className={issue.severity === "error" ? "badge badge--danger" : "badge badge--warning"}>
                      {issue.severity === "error" ? "Error" : "Warning"}
                    </span>
                    <span>{issue.message}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {guests.length > 0 ? (
              <Disclosure
                label={
                  <>
                    Set menu{" "}
                    {setMenuCourseCount ? (
                      <span className="badge badge--success">
                        {setMenuCourseCount} course{setMenuCourseCount === 1 ? "" : "s"}
                      </span>
                    ) : null}
                  </>
                }
                defaultOpen={!guests.some((guest) => guest.starter.trim() || guest.main.trim() || guest.dessert.trim())}
              >
                <div className="stack">
                  <p className="field-hint" style={{ margin: 0 }}>
                    For a set menu (e.g. 1-1-1) where choices aren&apos;t in the guest list. Used for any guest with no
                    choice for that course; a choice in the guest list always wins.
                  </p>
                  <div className="form-grid form-grid--3">
                    {(["starter", "main", "dessert"] as const).map((course) => (
                      <Field key={course} label={COLUMN_LABELS[course]}>
                        <input
                          value={setMenu[course]}
                          placeholder={course === "starter" ? "Ham hock terrine" : course === "main" ? "Roast sirloin of beef" : "Sticky toffee pudding"}
                          onChange={(event) => setSetMenu((previous) => ({ ...previous, [course]: event.target.value }))}
                        />
                      </Field>
                    ))}
                  </div>
                </div>
              </Disclosure>
            ) : null}
            {guests.length > 0 ? (
              <Disclosure label={`Last-minute edits (${guests.length} guest${guests.length === 1 ? "" : "s"})`}>
                <div className="stack stack--sm">
                  <div className="headcount" role="group" aria-label="Guests per table">
                    <button
                      type="button"
                      className={activeTableFilter === null ? "headcount-chip headcount-chip--on" : "headcount-chip"}
                      aria-pressed={activeTableFilter === null}
                      onClick={() => setTableFilter(null)}
                    >
                      All <span className="headcount-chip-count">{guests.length}</span>
                    </button>
                    {tableCounts.map(([table, count]) => {
                      const over = Boolean(seatsPerTable && count > seatsPerTable);
                      const on = activeTableFilter === table;
                      return (
                        <button
                          key={table || "__none__"}
                          type="button"
                          className={`headcount-chip${on ? " headcount-chip--on" : ""}${over || !table ? " headcount-chip--over" : ""}`}
                          aria-pressed={on}
                          title={
                            !table
                              ? "Guests with no table"
                              : over
                                ? `${count} guest${count === 1 ? "" : "s"} for ${seatsPerTable} seat${seatsPerTable === 1 ? "" : "s"}`
                                : `Show only ${formatTableLabel(table)}`
                          }
                          onClick={() => setTableFilter(on ? null : table)}
                        >
                          {table ? formatTableLabel(table) : "No table"} <span className="headcount-chip-count">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="guest-edit-bar">
                    <label>
                      Seats per table
                      <NumericInput
                        min={1}
                        max={500}
                        integer
                        allowEmpty
                        className="input-narrow"
                        placeholder="—"
                        value={seatsPerTable}
                        onCommit={setSeatsPerTable}
                      />
                      <span className="field-hint">
                        {seatsPerTable
                          ? overfullTables
                            ? `${overfullTables} table${overfullTables === 1 ? " is" : "s are"} over (shown in red)`
                            : "no table is over"
                          : "optional — flags over-full tables"}
                      </span>
                    </label>
                    <button type="button" className="btn-sm" onClick={addGuest}>
                      <Plus size={14} aria-hidden /> Add guest{activeTableFilter ? ` to ${formatTableLabel(activeTableFilter)}` : ""}
                    </button>
                  </div>
                  <datalist id="guest-table-options">
                    {tableCounts
                      .filter(([table]) => table)
                      .map(([table]) => (
                        <option key={table} value={table} />
                      ))}
                  </datalist>
                </div>
                <div className="table-wrap guest-edit-table">
                  <table>
                    <thead>
                      <tr>
                        {guestColumns.map((column) => (
                          <th key={column.key}>{column.label}</th>
                        ))}
                        {sortBySurname ? <th>Surname (A–Z)</th> : null}
                        <th>Dietary</th>
                        <th aria-label="Remove" />
                      </tr>
                    </thead>
                    <tbody>
                      {guests.map((guest, guestIndex) =>
                        activeTableFilter !== null && guest.tableNumber.trim() !== activeTableFilter && guest.id !== editingGuestId ? null : (
                        <tr
                          key={guest.id}
                          onFocus={() => setEditingGuestId(guest.id)}
                          onBlur={(event) => {
                            if (!event.currentTarget.contains(event.relatedTarget)) setEditingGuestId(null);
                          }}
                        >
                          {guestColumns.map((column) => (
                            <td key={column.key} className={`guest-cell--${column.key}`}>
                              <input
                                value={guest[column.key]}
                                list={column.key === "tableNumber" ? "guest-table-options" : undefined}
                                placeholder={
                                  column.key === "starter" || column.key === "main" || column.key === "dessert"
                                    ? setMenu[column.key]
                                    : undefined
                                }
                                aria-label={`${column.label} for ${guest.name || `guest ${guestIndex + 1}`}`}
                                onFocus={(event) => {
                                  if (column.key === "name") nameBeforeEditRef.current = event.target.value;
                                }}
                                onChange={(event) => updateGuest(guestIndex, { [column.key]: event.target.value })}
                                onBlur={() => {
                                  if (column.key === "name") dropOldSurname(guestIndex);
                                }}
                              />
                            </td>
                          ))}
                          {sortBySurname ? (
                            <td>
                              <input
                                value={guest.lastName ?? ""}
                                placeholder={splitFullName(guest.name).surname}
                                aria-label={`Surname for ${guest.name || `guest ${guestIndex + 1}`}`}
                                onChange={(event) => updateGuest(guestIndex, { lastName: event.target.value || undefined })}
                              />
                            </td>
                          ) : null}
                          <td>
                            <input
                              value={guest.dietaryOriginal}
                              aria-label={`Dietary for ${guest.name || `guest ${guestIndex + 1}`}`}
                              onChange={(event) =>
                                updateGuest(guestIndex, {
                                  dietaryOriginal: event.target.value,
                                  dietaryNormalized: normalizeDietary(event.target.value)
                                })
                              }
                            />
                          </td>
                          <td className="guest-row-actions">
                            <button
                              type="button"
                              className="icon-btn icon-btn--sm btn-danger"
                              aria-label={`Remove ${guest.name || `guest ${guestIndex + 1}`}`}
                              title="Remove guest"
                              onClick={() => removeGuest(guest.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                        )
                      )}
                    </tbody>
                  </table>
                </div>
              </Disclosure>
            ) : null}
          </div>
        ) : null}
      </Section>

      {/* 3 — Settings */}
      <Section
        step={3}
        title="Design and print settings"
        actions={
          <>
            {/* Resets after each pick so the same profile can be re-applied to undo tweaks. */}
            <select
              className="select-sm"
              value=""
              onChange={(event) => applyProfile(event.target.value)}
              aria-label="Load profile"
            >
              <option value="">Load profile…</option>
              {profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
            {canEdit ? (
              <button type="button" className="btn-sm" onClick={() => setProfileSaveOpen(true)}>
                Save as profile
              </button>
            ) : null}
          </>
        }
      >
        <Tabs<SettingsTab>
          value={settingsTab}
          onChange={setSettingsTab}
          aria-label="Settings"
          tabs={[
            { value: "branding", label: "Branding" },
            { value: "tablePlans", label: "Table plans" },
            { value: "placeCards", label: "Place cards" },
            { value: "menu", label: "Menu card" },
            { value: "dishes", label: "Dish names", badge: dishCount || undefined }
          ]}
        />

        {settingsTab === "branding" ? (
          <div className="stack">
            <div className="color-row">
              <ColorField
                label="Primary"
                value={theme.primaryColor}
                onChange={(value) => setTheme((previous) => ({ ...previous, primaryColor: value }))}
              />
              <ColorField
                label="Accent"
                value={theme.accentColor}
                onChange={(value) => setTheme((previous) => ({ ...previous, accentColor: value }))}
              />
              <ColorField
                label="Text"
                value={theme.textColor}
                onChange={(value) => setTheme((previous) => ({ ...previous, textColor: value }))}
              />
            </div>
            <p className="field-hint" style={{ margin: 0 }}>
              Primary is the menu card front background and the titles; accent is used for borders and table headings;
              text is the guest name on place cards. Very pale colours switch to dark text automatically so they stay
              readable.
            </p>
          </div>
        ) : null}

        {settingsTab === "tablePlans" ? (
          <div className="form-grid">
            <div className="inset stack">
              <h3 style={{ margin: 0 }}>By table</h3>
              <Field label="Paper" as="div">
                <Segmented
                  value={tablePlan.paperSize}
                  options={PAPER_OPTIONS}
                  onChange={(value) => setTablePlan((previous) => ({ ...previous, paperSize: value as PaperSize }))}
                />
              </Field>
              <Field label="Orientation" as="div">
                <Segmented
                  value={tablePlan.orientation}
                  options={ORIENTATION_OPTIONS}
                  onChange={(value) => setTablePlan((previous) => ({ ...previous, orientation: value }))}
                />
              </Field>
              <Field label="Tables per sheet" as="div">
                <div className="row">
                  <Segmented
                    value={tablePlan.tablesPerSheetMode}
                    options={DENSITY_OPTIONS}
                    onChange={(value) => setTablePlan((previous) => ({ ...previous, tablesPerSheetMode: value }))}
                  />
                  {tablePlan.tablesPerSheetMode === "manual" ? (
                    <NumericInput
                      integer
                      min={1}
                      max={24}
                      className="input-narrow"
                      aria-label="Tables per sheet"
                      value={tablePlan.tablesPerSheet}
                      onCommit={(value) => {
                        if (value != null) setTablePlan((previous) => ({ ...previous, tablesPerSheet: value }));
                      }}
                    />
                  ) : null}
                </div>
              </Field>
            </div>
            <div className="inset stack">
              <h3 style={{ margin: 0 }}>By person</h3>
              <Field label="Paper" as="div">
                <Segmented
                  value={tablePlanByPerson.paperSize}
                  options={PAPER_OPTIONS}
                  onChange={(value) => setTablePlanByPerson((previous) => ({ ...previous, paperSize: value as PaperSize }))}
                />
              </Field>
              <Field label="Orientation" as="div" hint="Landscape gives a two-column layout.">
                <Segmented
                  value={tablePlanByPerson.orientation}
                  options={ORIENTATION_OPTIONS}
                  onChange={(value) => setTablePlanByPerson((previous) => ({ ...previous, orientation: value }))}
                />
              </Field>
              <Field
                label="Sort by"
                as="div"
                hint={
                  tablePlanByPerson.sortBy === "surname"
                    ? "Prints “Surname, First name” under A–Z letter headings. Fix any surname guessed wrongly in Last-minute edits."
                    : undefined
                }
              >
                <Segmented
                  value={tablePlanByPerson.sortBy ?? "firstName"}
                  options={[
                    { value: "firstName" as const, label: "First name" },
                    { value: "surname" as const, label: "Surname" }
                  ]}
                  onChange={(value) => setTablePlanByPerson((previous) => ({ ...previous, sortBy: value }))}
                />
              </Field>
              <Field label="Rows per page" as="div">
                <div className="row">
                  <Segmented
                    value={tablePlanByPerson.tablesPerSheetMode}
                    options={DENSITY_OPTIONS}
                    onChange={(value) => setTablePlanByPerson((previous) => ({ ...previous, tablesPerSheetMode: value }))}
                  />
                  {tablePlanByPerson.tablesPerSheetMode === "manual" ? (
                    <NumericInput
                      integer
                      min={1}
                      max={500}
                      className="input-narrow"
                      aria-label="Rows per page"
                      title="Guests per page. The page still holds only as many as fit."
                      value={tablePlanByPerson.tablesPerSheet}
                      onCommit={(value) => {
                        if (value != null) setTablePlanByPerson((previous) => ({ ...previous, tablesPerSheet: value }));
                      }}
                    />
                  ) : null}
                </div>
              </Field>
            </div>
            <div className="inset stack span-all">
              <h3 style={{ margin: 0 }}>Table cards</h3>
              <p className="field-hint" style={{ margin: 0 }}>
                One A4 sheet per table. Fold it in half along the dashed line and it stands as a tent, with the table
                on both sides.
              </p>
              <Switch
                checked={tableCard.showGuests}
                onChange={(checked) => setTableCard((previous) => ({ ...previous, showGuests: checked }))}
                label="List the table's guests"
                hint="Turn off for a card with just the table number or name."
              />
              <Switch
                checked={tableCard.showEventName}
                onChange={(checked) => setTableCard((previous) => ({ ...previous, showEventName: checked }))}
                label="Show the event name"
              />
            </div>
            <p className="field-hint span-all" style={{ margin: 0 }}>
              Floorplans have their own tool now — see{" "}
              <Link href="/floorplans" className="text-link">
                Floorplans
              </Link>
              .
            </p>
          </div>
        ) : null}

        {settingsTab === "placeCards" ? (
          <div className="stack">
            <p className="field-hint" style={{ margin: 0 }}>
              Six guests per sheet: rows 2, 4 and 6 carry the guest details; rows 1, 3 and 5 are tent backs with the
              client logo.
            </p>
            <div className="stack stack--sm">
              <Switch
                checked={placeCard.showTable !== false}
                onChange={(checked) => setPlaceCard((previous) => ({ ...previous, showTable: checked }))}
                label="Show table"
              />
              <Switch
                checked={placeCard.showMenu !== false}
                onChange={(checked) => setPlaceCard((previous) => ({ ...previous, showMenu: checked }))}
                label="Show menu choices"
                hint="Turn off for a set menu, where every card would say the same thing."
              />
              <Switch
                checked={placeCard.showDietary !== false}
                onChange={(checked) => setPlaceCard((previous) => ({ ...previous, showDietary: checked }))}
                label="Show dietary requirements"
                hint="Turn off for name cards at a non-dining event."
              />
            </div>
            {placeCard.showDietary === false && selectedDocuments.includes("placeCards") ? (
              <Callout tone="warning">
                Dietary requirements won&apos;t be printed on place cards. Make sure service staff have them from the
                service plan.
              </Callout>
            ) : null}
            <div className="form-grid">
              <Field label="Stock name">
                <input
                  value={placeCard.stockName}
                  onChange={(event) => setPlaceCard((previous) => ({ ...previous, stockName: event.target.value }))}
                />
              </Field>
            </div>
            <Disclosure label="Card dimensions (reference only)">
              <div className="form-grid form-grid--3">
                <Field label="Card width (mm)">
                  <input
                    type="number"
                    value={placeCard.cardWidthMm}
                    onChange={(event) =>
                      setPlaceCard((previous) => ({ ...previous, cardWidthMm: Number(event.target.value) || 0 }))
                    }
                  />
                </Field>
                <Field label="Card height (mm)">
                  <input
                    type="number"
                    value={placeCard.cardHeightMm}
                    onChange={(event) =>
                      setPlaceCard((previous) => ({ ...previous, cardHeightMm: Number(event.target.value) || 0 }))
                    }
                  />
                </Field>
              </div>
            </Disclosure>
          </div>
        ) : null}

        {settingsTab === "menu" ? (
          <div className="stack">
          <MenuCardEditor courses={menuCourses} layout={menuCard} onChange={setMenuCard} />
          <div className="form-grid">
            <Field label="Before the first course" hint="e.g. bread and butter">
              <textarea
                rows={3}
                placeholder="Bread and butter"
                value={menuBooklet.preMealText ?? ""}
                onChange={(event) => setMenuBooklet((previous) => ({ ...previous, preMealText: event.target.value }))}
              />
            </Field>
            <Field label="After the last course" hint="e.g. tea and coffee">
              <textarea
                rows={3}
                placeholder="Fairtrade Tea & Coffee"
                value={menuBooklet.postMealText ?? ""}
                onChange={(event) => setMenuBooklet((previous) => ({ ...previous, postMealText: event.target.value }))}
              />
            </Field>
          </div>
          </div>
        ) : null}

        {settingsTab === "dishes" ? (
          dishCount === 0 ? (
            <p className="text-muted" style={{ margin: 0 }}>
              Check the guest list first — every dish it contains will appear here so you can rename it.
            </p>
          ) : (
            <div className="stack">
              <p className="field-hint" style={{ margin: 0 }}>
                <strong>Short name</strong> is used on place cards, service plans and table plans.{" "}
                <strong>Long name</strong> is used on the menu card.
              </p>
              <div className="dish-table">
                <div className="dish-table-head">
                  <span>From guest list</span>
                  <span>Short name</span>
                  <span>Long name</span>
                </div>
                {Object.entries(dishNameOverrides).map(([originalName, override]) => (
                  <div key={originalName} className="dish-table-row">
                    <span className="dish-table-source">{originalName}</span>
                    <label className="dish-table-cell">
                    <span className="dish-table-mobile-label">Short name</span>
                    <textarea
                      rows={1}
                      autoComplete="off"
                      aria-label={`Short name for ${originalName}`}
                      value={override.shortName}
                      onChange={(event) => {
                        const value = event.target.value;
                        const before = override.shortName.trim() || originalName;
                        const after = value.trim() || originalName;
                        // A merge group lists dishes by short name; keep it pointing at this dish as it is renamed.
                        const sharedWithAnother = Object.entries(dishNameOverrides).some(
                          ([other, entry]) => other !== originalName && (entry.shortName.trim() || other) === before
                        );
                        if (!sharedWithAnother) renameInMergeGroups(before, after);
                        setDishNameOverrides((previous) => ({
                          ...previous,
                          [originalName]: { ...previous[originalName], shortName: value }
                        }));
                      }}
                    />
                    </label>
                    <label className="dish-table-cell">
                    <span className="dish-table-mobile-label">Long name</span>
                    <textarea
                      rows={1}
                      autoComplete="off"
                      aria-label={`Long name for ${originalName}`}
                      value={override.longName}
                      onChange={(event) =>
                        setDishNameOverrides((previous) => ({
                          ...previous,
                          [originalName]: { ...previous[originalName], longName: event.target.value }
                        }))
                      }
                    />
                    </label>
                  </div>
                ))}
              </div>

              <Disclosure label="Merge duplicate spellings on the menu" defaultOpen={dishMenuDuplicateGroups.length > 0}>
                <div className="stack">
                  <p className="field-hint" style={{ margin: 0 }}>
                    If the same dish still appears twice after renaming (e.g. <em>Beef</em> and <em>beef</em>), tick both
                    to print it once on the menu. Place cards and service plans keep each guest&apos;s wording.
                  </p>
                  {uniqueEffectiveDishes.length >= 2 ? (
                    <>
                      <div className="chip-group">
                        {uniqueEffectiveDishes.map((dish) => (
                          <label
                            key={dish}
                            className={mergedDishes.has(dish) ? "chip chip--disabled" : "chip"}
                            title={mergedDishes.has(dish) ? "Already in a merge group below" : undefined}
                          >
                            <input
                              type="checkbox"
                              disabled={mergedDishes.has(dish)}
                              checked={menuMergePick.includes(dish)}
                              onChange={(event) =>
                                setMenuMergePick((previous) =>
                                  event.target.checked ? [...previous, dish] : previous.filter((item) => item !== dish)
                                )
                              }
                            />
                            {dish}
                          </label>
                        ))}
                      </div>
                      <div className="row">
                        <button type="button" className="btn-sm" disabled={menuMergePick.length < 2} onClick={addMenuDuplicateGroup}>
                          Merge {menuMergePick.length >= 2 ? `${menuMergePick.length} dishes` : "selected"}
                        </button>
                        <span className="field-hint">The menu line defaults to the first spelling A–Z; edit it below.</span>
                      </div>
                    </>
                  ) : null}
                  {dishMenuDuplicateGroups.map((group) => (
                    <div key={group.id} className="inset row row--top" style={{ flexWrap: "nowrap" }}>
                      <div className="stack stack--sm" style={{ flex: 1, minWidth: 0 }}>
                        <Field label="Prints on the menu as">
                          <input
                            value={group.canonical}
                            onChange={(event) =>
                              setDishMenuDuplicateGroups((previous) =>
                                previous.map((entry) =>
                                  entry.id === group.id ? { ...entry, canonical: event.target.value } : entry
                                )
                              )
                            }
                          />
                        </Field>
                        <span className="field-hint">Merges: {group.match.join(" · ")}</span>
                      </div>
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm"
                        aria-label="Remove merge group"
                        onClick={() =>
                          setDishMenuDuplicateGroups((previous) => previous.filter((entry) => entry.id !== group.id))
                        }
                      >
                        <X size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              </Disclosure>
            </div>
          )
        ) : null}
      </Section>

      {reupload ? (
        <ReuploadReview
          baseline={importedGuests.length ? importedGuests : guests}
          current={guests}
          next={reupload.next}
          onCancel={() => {
            setReupload(null);
            setExportUnlocked(guests.length > 0);
          }}
          onApply={(result) => {
            setGuests(result.guests);
            setImportedGuests(result.baseline);
            setIssues(issuesAfterEdits(result.guests, reupload.fileIssues));
            setExportUnlocked(result.guests.length > 0);
            setTableFilter(null);
            setReupload(null);
          }}
        />
      ) : null}

      {profileSaveOpen ? (
        <Modal
          title="Save as profile"
          size="sm"
          onClose={() => setProfileSaveOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setProfileSaveOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn-primary" onClick={() => void saveCurrentProfile()}>
                Save profile
              </button>
            </>
          }
        >
          <div className="stack">
            <p className="text-muted" style={{ margin: 0 }}>
              Profiles store colours and print settings to reuse on future events. Event details and logos stay with the
              event.
            </p>
            <Field label="Profile name" hint="Using an existing name updates that profile.">
              <input
                value={profileName}
                autoFocus
                onChange={(event) => setProfileName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void saveCurrentProfile();
                }}
              />
            </Field>
          </div>
        </Modal>
      ) : null}

      {/* 4 — Export */}
      <Section step={4} title="Download">
        <div className="stack">
          <div className="doc-grid">
            {DOCUMENTS.map((document) => {
              const checked = selectedDocuments.includes(document.id);
              return (
                <label key={document.id} className={checked ? "doc-option doc-option--on" : "doc-option"}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => {
                      setSelectedDocuments((previous) =>
                        checked ? previous.filter((item) => item !== document.id) : [...previous, document.id]
                      );
                    }}
                  />
                  <span className="doc-option-text">
                    <span className="doc-option-title">{document.label}</span>
                    <span className="doc-option-desc">{document.description}</span>
                  </span>
                </label>
              );
            })}
          </div>
          <div className="row" style={{ gap: 24, alignItems: "flex-start" }}>
            <Field label="Format" as="div">
              <Segmented
                value={outputFormat}
                options={[
                  { value: "pdf", label: "PDF" },
                  { value: "png", label: "PNG" }
                ]}
                onChange={setOutputFormat}
              />
            </Field>
            <Field
              label="Files"
              as="div"
              hint={outputFormat === "png" ? "PNG exports come as a ZIP of page images." : undefined}
            >
              <Segmented
                value={bundleMode}
                disabled={outputFormat === "png"}
                options={[
                  { value: "zip", label: "ZIP of all" },
                  { value: "single", label: "Single PDF", title: "Only when exactly one document is ticked" }
                ]}
                onChange={setBundleMode}
              />
            </Field>
          </div>
          <Switch
            checked={normalizeGuestNamesToTitleCase}
            onChange={setNormalizeGuestNamesToTitleCase}
            label="Convert guest names to title case"
            hint="Handy for ALL CAPS lists. Names already in mixed case, like McDonald, stay as typed."
          />
          {singleFileBlocked ? (
            <Callout tone="warning">Single PDF needs exactly one document ticked.</Callout>
          ) : null}
        </div>
        <div className="card-foot card-foot--inset card-foot--between">
          <div className="export-progress">
            {exportProgressPct > 0 ? (
              <>
                <div className="progress">
                  <div className="progress-bar" style={{ width: `${exportProgressPct}%` }} />
                </div>
                <span className="text-muted text-sm">
                  {exportProgressPct < 100 ? `Generating… ${exportProgressPct}%` : "Done"}
                </span>
              </>
            ) : !exportUnlocked ? (
              <span className="text-muted text-sm">Check the guest list (step 1) to enable downloads.</span>
            ) : (
              <button type="button" className="btn-sm" onClick={downloadKitchenCsv} title="Dish totals and the table-by-dish grid as a spreadsheet">
                <FileSpreadsheet size={14} aria-hidden /> Kitchen summary CSV
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn-primary btn-lg"
            disabled={loadingExport || loadingPreview || !exportUnlocked}
            title={!exportUnlocked ? "Check the guest list first." : undefined}
            onClick={exportDocuments}
          >
            <Download size={16} aria-hidden />
            {loadingExport ? "Generating…" : "Generate and download"}
          </button>
        </div>
      </Section>

      </div>
      {showPreview ? (
        <PreviewPanel documents={DOCUMENTS} buildBody={(documentType) => JSON.stringify(buildGenerateBody([documentType], "single"))} />
      ) : null}
      </div>

      {exportWarnings.length > 0 ? (
        <Callout tone="warning">
          <strong>Check these before printing:</strong>
          <ul>
            {exportWarnings.map((warning, index) => (
              <li key={`${warning}-${index}`}>{warning}</li>
            ))}
          </ul>
        </Callout>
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
