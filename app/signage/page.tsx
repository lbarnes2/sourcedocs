"use client";

import { useAccess } from "@/app/components/CurrentUser";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CalendarDays, Download, MonitorPlay, Plus, Signpost, X } from "lucide-react";
import { ArrowSymbolPicker } from "./ArrowSymbolPicker";
import { TITLE_BREAK_HINT, TitleInput } from "./TitleInput";
import { titleOnOneLine } from "@/lib/signage/titleText";
import { GeneralSignTab } from "./GeneralSignTab";
import { SendToScreenDialog, type SendablePage } from "./SendToScreenDialog";
import { PackSummary } from "./SignPackEditor";
import { SignBackgroundPicker, loadSignPosters, type SignPosters } from "./SignBackgroundPicker";
import { SignPreview, type PreviewSign } from "./SignPreview";
import { posterFitsSign } from "@/lib/displayBackgrounds/margins";
import { LogoPicker } from "@/app/components/LogoPicker";
import {
  Callout,
  ColorField,
  Disclosure,
  Field,
  PageHeader,
  Section,
  Segmented,
  Switch,
  Tabs,
  Toasts
} from "@/app/components/ui";
import { defaultSignageTheme } from "@/lib/defaults";
import { PAPER_SIZE_OPTIONS, paperSizeFileSuffix, pdfPageDimensions } from "@/lib/paperSizes";
import { readResponseError } from "@/lib/http/readError";
import { downloadBlob, downloadPdfBlobAsPngs, downloadPdfBlobsAsPngZip } from "@/lib/pdf/pdfToPngExport";
import * as limits from "@/lib/validation/limits";
import { labelForArrow } from "@/lib/signage/arrowOptions";
import { SIGNAGE_LOGO_NONE_SENTINEL } from "@/lib/signage/logoSelection";
import { fetchEvent } from "@/lib/events/client";
import { eventDateText } from "@/lib/events/date";
import { eventPlace } from "@/lib/events/place";
import { fetchVenues } from "@/lib/venues/client";
import type {
  EventRecord,
  PaperSize,
  SignageArrowDirection,
  SignageDualEventArrangement,
  SignageThemeColors,
  VenueSignageProfile
} from "@/types";

function signageLogoKeyForApi(key: string): string | null | undefined {
  if (key === SIGNAGE_LOGO_NONE_SENTINEL) return null;
  const t = key.trim();
  return t ? t : undefined;
}

type LogoItem = { key: string; label: string; assetUrl: string };
type Orientation = "portrait" | "landscape";
type OutputFormat = "pdf" | "png";
type SignageTab = "pack" | "single" | "general";

const PAPER_OPTIONS = PAPER_SIZE_OPTIONS.map((o) => ({ value: o.value, label: o.value }));
const ORIENTATION_OPTIONS = [
  { value: "portrait" as const, label: "Portrait" },
  { value: "landscape" as const, label: "Landscape" }
];
const FORMAT_OPTIONS = [
  { value: "pdf" as const, label: "PDF" },
  { value: "png" as const, label: "PNG" }
];
const ARRANGEMENT_OPTIONS = [
  { value: "sideBySide" as const, label: "Side by side", title: "Two columns, arrows under each title" },
  { value: "stacked" as const, label: "Stacked", title: "Portrait: one above the other with a divider. Landscape: arrow beside each block." }
];

async function downloadPdf(response: Response, fallbackName: string) {
  const blob = await response.blob();
  const cd = response.headers.get("Content-Disposition");
  const m = cd?.match(/filename="([^"]+)"/);
  const name = m?.[1] ?? fallbackName;
  downloadBlob(blob, name.endsWith(".pdf") ? name : `${name}.pdf`);
}

function downloadPdfBase64(base64: string, filename: string) {
  downloadBlob(pdfBase64ToBlob(base64), filename.endsWith(".pdf") ? filename : `${filename}.pdf`);
}

function pdfBase64ToBlob(base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: "application/pdf" });
}

/* -------------------------------------------------------------------------- */
/* Second event block (shared by single signs and profile sign slots)          */
/* -------------------------------------------------------------------------- */

type SecondEventValue = {
  eventName: string;
  arrow: SignageArrowDirection;
  arrangement: SignageDualEventArrangement;
  venue: string;
  subVenue: string;
  date: string;
};

function SecondEventBlock({
  value,
  onChange,
  onRemove,
  disabled,
  namePlaceholder,
  fallbackHint
}: {
  value: SecondEventValue;
  onChange: (patch: Partial<SecondEventValue>) => void;
  onRemove: () => void;
  disabled?: boolean;
  namePlaceholder?: string;
  fallbackHint: string;
}) {
  const hasOwnDetails = Boolean(value.venue || value.subVenue || value.date);
  return (
    <div className="second-event">
      <div className="second-event-head">
        <div>
          <div className="second-event-title">Second event</div>
          <div className="field-hint">Shares this sign with the first event, with its own arrow.</div>
        </div>
        <button type="button" className="btn-ghost btn-sm" onClick={onRemove} disabled={disabled}>
          <X size={14} aria-hidden /> Remove
        </button>
      </div>
      <div className="form-grid form-grid--3">
        <Field label="Event name" hint={TITLE_BREAK_HINT} className="span-2">
          <TitleInput
            value={value.eventName}
            maxLength={limits.MAX_EVENT_NAME_CHARS}
            placeholder={namePlaceholder}
            onChange={(eventName) => onChange({ eventName })}
          />
        </Field>
        <Field label="Arrow" as="div">
          <ArrowSymbolPicker
            value={value.arrow}
            onChange={(arrow) => onChange({ arrow })}
            disabled={disabled}
            aria-label="Second event arrow"
          />
        </Field>
        <Field label="Layout" as="div" className="span-all">
          <Segmented
            value={value.arrangement}
            options={ARRANGEMENT_OPTIONS}
            onChange={(arrangement) => onChange({ arrangement })}
            aria-label="Two-event layout"
          />
        </Field>
      </div>
      <Disclosure label="Different venue or date for this event" defaultOpen={hasOwnDetails} className="second-event-more">
        <div className="form-grid form-grid--3">
          <Field label="Venue line">
            <input
              value={value.venue}
              maxLength={limits.MAX_SIGNAGE_VENUE_LABEL_CHARS}
              placeholder="Same as first event"
              onChange={(e) => onChange({ venue: e.target.value })}
            />
          </Field>
          <Field label="Room line">
            <input
              value={value.subVenue}
              maxLength={limits.MAX_SIGNAGE_VENUE_LABEL_CHARS}
              placeholder="Same as first event"
              onChange={(e) => onChange({ subVenue: e.target.value })}
            />
          </Field>
          <Field label="Date line">
            <input
              value={value.date}
              maxLength={limits.MAX_SIGNAGE_EVENT_DATE_CHARS}
              placeholder="Same as first event"
              onChange={(e) => onChange({ date: e.target.value })}
            />
          </Field>
        </div>
        <p className="field-hint" style={{ margin: "8px 0 0" }}>
          {fallbackHint}
        </p>
      </Disclosure>
    </div>
  );
}

function AddSecondEventButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="btn-dashed" onClick={onClick} disabled={disabled}>
      <Plus size={15} aria-hidden /> Add a second event to this sign
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* Page                                                                       */
/* -------------------------------------------------------------------------- */

export default function SignagePage() {
  const { canEdit } = useAccess();
  const [tab, setTab] = useState<SignageTab>("pack");
  const [profiles, setProfiles] = useState<VenueSignageProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [packsFailed, setPacksFailed] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** The event these signs were started from. */
  const [event, setEvent] = useState<EventRecord | null>(null);
  const [busy, setBusy] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [venueLogos, setVenueLogos] = useState<LogoItem[]>([]);
  const [clientLogos, setClientLogos] = useState<LogoItem[]>([]);
  const [logosConfigured, setLogosConfigured] = useState(false);

  const [packEventName, setPackEventName] = useState("");
  const [packVenueKey, setPackVenueKey] = useState("");
  const [packClientKey, setPackClientKey] = useState("");
  const [packBackground, setPackBackground] = useState("");
  const [posters, setPosters] = useState<SignPosters>({ items: [], defaultKey: null });
  const [packOverrideTheme, setPackOverrideTheme] = useState(false);
  const [packPrimary, setPackPrimary] = useState(defaultSignageTheme.primaryColor);
  const [packAccent, setPackAccent] = useState(defaultSignageTheme.accentColor);
  const [packText, setPackText] = useState(defaultSignageTheme.textColor);
  const [packVenueOverride, setPackVenueOverride] = useState("");
  const [packSubVenueOverride, setPackSubVenueOverride] = useState("");
  const [packEventDate, setPackEventDate] = useState("");
  const [packOutputFormat, setPackOutputFormat] = useState<OutputFormat>("pdf");

  const [adhocEventName, setAdhocEventName] = useState("");
  const [adhocEventName2, setAdhocEventName2] = useState("");
  const [adhocPaper, setAdhocPaper] = useState<PaperSize>("A4");
  const [adhocBackground, setAdhocBackground] = useState("");
  const [adhocOrientation, setAdhocOrientation] = useState<Orientation>("portrait");
  const [adhocArrow, setAdhocArrow] = useState<SignageArrowDirection>("left");
  const [adhocSecondaryArrow, setAdhocSecondaryArrow] = useState<SignageArrowDirection>("none");
  const [adhocVenueKey, setAdhocVenueKey] = useState("");
  const [adhocClientKey, setAdhocClientKey] = useState("");
  const [adhocTheme, setAdhocTheme] = useState<SignageThemeColors>({ ...defaultSignageTheme });
  const [adhocVenueLine, setAdhocVenueLine] = useState("");
  const [adhocSubVenueLine, setAdhocSubVenueLine] = useState("");
  const [adhocEventDate, setAdhocEventDate] = useState("");
  const [adhocMessage, setAdhocMessage] = useState("");
  const [adhocDualArrangement, setAdhocDualArrangement] = useState<SignageDualEventArrangement>("sideBySide");
  const [adhocSecondaryVenueLine, setAdhocSecondaryVenueLine] = useState("");
  const [adhocSecondarySubVenueLine, setAdhocSecondarySubVenueLine] = useState("");
  const [adhocSecondaryEventDate, setAdhocSecondaryEventDate] = useState("");
  const [adhocOutputFormat, setAdhocOutputFormat] = useState<OutputFormat>("pdf");

  const adhocDual = adhocSecondaryArrow !== "none";

  const [sendDialog, setSendDialog] = useState<{ title: string; loadPdf: () => Promise<Blob>; pages: SendablePage[] } | null>(null);

  const savedProfile = useMemo(() => profiles.find((p) => p.id === selectedId) ?? null, [profiles, selectedId]);

  /** The pack's 16:9 display signs, as pages of its 16:9 PDF (repeat copies of a sign are offered once). */
  const packScreenPages = useMemo<SendablePage[]>(() => {
    const pages: SendablePage[] = [];
    let pageNumber = 1;
    savedProfile?.slots.forEach((slot, index) => {
      if (slot.paperSize !== "16:9" || slot.count < 1) return;
      const what = slot.message?.trim() ? `${labelForArrow(slot.arrow)} · ${slot.message.trim()}` : labelForArrow(slot.arrow);
      pages.push({ pageNumber, label: `Sign ${index + 1}: ${what}`, orientation: slot.orientation });
      pageNumber += slot.count;
    });
    return pages;
  }, [savedProfile]);

  const loadProfiles = useCallback(async () => {
    setError("");
    try {
      const r = await fetch("/api/signage/venues");
      if (!r.ok) throw new Error("bad status");
      const data = (await r.json()) as { profiles: VenueSignageProfile[] };
      setProfiles(data.profiles);
      setPacksFailed(false);
      return data.profiles;
    } catch {
      setPacksFailed(true);
      setError("Failed to load venue sign packs.");
      return undefined;
    }
  }, []);

  const loadLogos = useCallback(async () => {
    try {
      const [vr, cr] = await Promise.all([fetch("/api/logos/venue"), fetch("/api/logos/client")]);
      const vj = vr.ok ? await vr.json() : { configured: false, items: [] };
      const cj = cr.ok ? await cr.json() : { configured: false, items: [] };
      setVenueLogos(vj.items ?? []);
      setClientLogos(cj.items ?? []);
      setLogosConfigured(Boolean(vj.configured));
    } catch {
      setLogosConfigured(false);
    }
  }, []);

  /** The general sign tab mounts on first visit and then stays mounted, so its form survives tab switches. */
  const [generalVisited, setGeneralVisited] = useState(false);
  useEffect(() => {
    if (tab === "general") setGeneralVisited(true);
  }, [tab]);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      await Promise.all([loadProfiles(), loadLogos(), loadSignPosters().then(setPosters)]);
      setLoading(false);
    })();
  }, [loadProfiles, loadLogos]);

  const [didInitialPick, setDidInitialPick] = useState(false);
  useEffect(() => {
    if (loading || didInitialPick) return;
    const params = new URLSearchParams(window.location.search);
    const eventId = params.get("event");
    if (!profiles.length && !eventId) return;
    setDidInitialPick(true);
    if (params.get("tab") === "single") setTab("single");
    // The Venues page links here with ?venue=<id> to print that venue's pack.
    const wanted = profiles.find((p) => p.id === params.get("venue"));
    if (eventId) void startFromEvent(eventId, wanted?.id);
    else selectProfile((wanted ?? profiles[0]).id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, didInitialPick, profiles]);

  /** An event's page links here with ?event=<id>: fill in both kinds of sign with its details. */
  async function startFromEvent(eventId: string, packId?: string) {
    try {
      const [found, venues] = await Promise.all([fetchEvent(eventId), fetchVenues()]);
      const place = eventPlace(found, venues);
      const date = eventDateText(found);
      const logoKey = found.clientLogoKey ?? "";
      setEvent(found);
      setPackEventName(found.name);
      setPackEventDate(date);
      setPackClientKey(logoKey);
      setAdhocEventName(found.name);
      setAdhocEventDate(date);
      setAdhocClientKey(logoKey);
      if (place) {
        setAdhocVenueKey(place.venue.logoKey ?? "");
        setAdhocVenueLine(place.venue.name.slice(0, limits.MAX_SIGNAGE_VENUE_LABEL_CHARS));
        if (place.rooms.length === 1) setAdhocSubVenueLine(place.rooms[0].name.slice(0, limits.MAX_SIGNAGE_VENUE_LABEL_CHARS));
      }
      // Its first room's pack, or the venue's own. Never some other venue's: that would print the wrong signs.
      const ids = place ? [...place.rooms.map((r) => `${place.venue.id}/${r.id}`), place.venue.id] : [];
      const pack = packId ?? ids.find((id) => profiles.some((p) => p.id === id));
      if (pack) selectProfile(pack);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the event.");
    }
  }

  function selectProfile(id: string) {
    const p = profiles.find((x) => x.id === id);
    if (!p) return;
    setSelectedId(id);
    setPackOverrideTheme(false);
    setPackPrimary(p.theme.primaryColor);
    setPackAccent(p.theme.accentColor);
    setPackText(p.theme.textColor);
    // These were typed for the pack being left: another venue or room must not print them.
    setPackVenueOverride("");
    setPackSubVenueOverride("");
    setPackVenueKey("");
  }

  function removeAdhocSecondEvent() {
    setAdhocSecondaryArrow("none");
    setAdhocEventName2("");
    setAdhocDualArrangement("sideBySide");
    setAdhocSecondaryVenueLine("");
    setAdhocSecondarySubVenueLine("");
    setAdhocSecondaryEventDate("");
  }

  function packProblem(): string | null {
    if (!selectedId) return "Choose a venue first.";
    if (!packEventName.trim()) return "Enter an event name for the pack.";
    return null;
  }

  function packRequestBody() {
    const themeOverride = packOverrideTheme
      ? {
          primaryColor: packPrimary.trim(),
          accentColor: packAccent.trim(),
          textColor: packText.trim()
        }
      : undefined;
    const venueLogoKey = signageLogoKeyForApi(packVenueKey);
    const clientLogoKey = signageLogoKeyForApi(packClientKey);
    const body = {
      mode: "pack" as const,
      venueProfileId: savedProfile?.venueId ?? selectedId,
      ...(savedProfile?.roomId ? { roomId: savedProfile.roomId } : {}),
      eventName: packEventName.trim(),
      themeOverride,
      ...(venueLogoKey !== undefined ? { venueLogoKey } : {}),
      ...(clientLogoKey !== undefined ? { clientLogoKey } : {}),
      ...(packVenueOverride.trim() ? { venueLabel: packVenueOverride.trim() } : {}),
      ...(packSubVenueOverride.trim() ? { subVenueLabel: packSubVenueOverride.trim() } : {}),
      ...(packEventDate.trim() ? { eventDate: packEventDate.trim() } : {}),
      ...(packBackground ? { background: packBackground } : {})
    };
    return body;
  }

  async function generatePack() {
    const problem = packProblem();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const body = packRequestBody();
      const r = await fetch("/api/signage/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!r.ok) {
        throw new Error(await readResponseError(r, "Generation failed."));
      }
      const ct = r.headers.get("content-type") ?? "";
      if (ct.includes("application/json")) {
        const data = (await r.json()) as {
          split?: boolean;
          filenameBase?: string;
          pdfs?: Array<{ fileSuffix: string; base64: string }>;
        };
        const base = data.filenameBase?.trim() || "signage";
        const pdfs = data.pdfs ?? [];
        if (!pdfs.length) {
          throw new Error("No PDFs were generated.");
        }
        if (packOutputFormat === "png") {
          await downloadPdfBlobsAsPngZip(
            pdfs.map((pdf) => ({
              blob: pdfBase64ToBlob(pdf.base64),
              baseName: `${base}-${pdf.fileSuffix}`
            })),
            `${base}-png.zip`
          );
        } else {
          // One PDF per paper size (for printer tray selection). Space the downloads out so
          // browsers treat them as separate user-initiated files.
          pdfs.forEach((pdf, index) => {
            const delay = index * 700;
            window.setTimeout(() => downloadPdfBase64(pdf.base64, `${base}-${pdf.fileSuffix}.pdf`), delay);
          });
          if (pdfs.length > 1) {
            setNotice(
              `Downloading ${pdfs.length} PDFs (one per paper size). If your browser asks, allow multiple downloads for this site.`
            );
          }
        }
      } else {
        const fallbackName = `signage-${titleOnOneLine(packEventName)}`;
        if (packOutputFormat === "png") {
          await downloadPdfBlobAsPngs(await r.blob(), fallbackName);
        } else {
          await downloadPdf(r, fallbackName);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Generation failed.");
    } finally {
      setBusy(false);
    }
  }

  function adhocProblem(): string | null {
    if (!adhocEventName.trim()) return "Enter an event name.";
    if (adhocDual && !adhocEventName2.trim()) return "Enter a name for the second event, or remove it from the sign.";
    return null;
  }

  function adhocRequestBody(paperSize: PaperSize) {
    const body = {
      mode: "adhoc" as const,
      eventName: adhocEventName.trim(),
      paperSize,
      orientation: adhocOrientation,
      arrow: adhocArrow,
      theme: adhocTheme,
      venueLogoKey: signageLogoKeyForApi(adhocVenueKey),
      clientLogoKey: signageLogoKeyForApi(adhocClientKey),
      ...(adhocVenueLine.trim() ? { venueLabel: adhocVenueLine.trim() } : {}),
      ...(adhocSubVenueLine.trim() ? { subVenueLabel: adhocSubVenueLine.trim() } : {}),
      ...(adhocEventDate.trim() ? { eventDate: adhocEventDate.trim() } : {}),
      ...(!adhocDual && adhocMessage.trim() ? { message: adhocMessage.trim() } : {}),
      ...(adhocBackground ? { background: adhocBackground } : {}),
      ...(adhocDual
        ? {
            secondaryArrow: adhocSecondaryArrow,
            dualEventArrangement: adhocDualArrangement,
            ...(adhocEventName2.trim() ? { eventName2: adhocEventName2.trim() } : {}),
            ...(adhocSecondaryVenueLine.trim() ? { secondaryVenueLabel: adhocSecondaryVenueLine.trim() } : {}),
            ...(adhocSecondarySubVenueLine.trim() ? { secondarySubVenueLabel: adhocSecondarySubVenueLine.trim() } : {}),
            ...(adhocSecondaryEventDate.trim() ? { secondaryEventDate: adhocSecondaryEventDate.trim() } : {})
          }
        : {})
    };
    return body;
  }

  async function generateAdhoc() {
    const problem = adhocProblem();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const body = adhocRequestBody(adhocPaper);
      const r = await fetch("/api/signage/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!r.ok) {
        throw new Error(await readResponseError(r, "Generation failed."));
      }
      const fallbackName = `signage-${titleOnOneLine(adhocEventName)}`;
      if (adhocOutputFormat === "png") {
        await downloadPdfBlobAsPngs(await r.blob(), fallbackName);
      } else {
        await downloadPdf(r, fallbackName);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Generation failed.");
    } finally {
      setBusy(false);
    }
  }

  async function fetchSignPdf(body: unknown): Promise<Response> {
    const r = await fetch("/api/signage/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!r.ok) throw new Error(await readResponseError(r, "Generation failed."));
    return r;
  }

  /** Put this sign on a TV: always drawn 16:9, whatever paper is chosen for printing. */
  function sendAdhocToScreen() {
    const problem = adhocProblem();
    if (problem) {
      setError(problem);
      return;
    }
    const body = adhocRequestBody("16:9");
    const names = [adhocEventName, ...(adhocDual ? [adhocEventName2] : [])].map(titleOnOneLine).join(" / ");
    setError("");
    setSendDialog({
      title: `Single sign: ${names}`,
      pages: [{ pageNumber: 1, label: names, orientation: adhocOrientation }],
      loadPdf: async () => (await fetchSignPdf(body)).blob()
    });
  }

  function sendPackToScreen() {
    const problem = packProblem();
    if (problem) {
      setError(problem);
      return;
    }
    const body = packRequestBody();
    setError("");
    setSendDialog({
      title: `${savedProfile?.name ?? "Sign pack"}: ${titleOnOneLine(packEventName)}`,
      pages: packScreenPages,
      loadPdf: async () => {
        const data = (await (await fetchSignPdf(body)).json()) as { pdfs?: Array<{ fileSuffix: string; base64: string }> };
        const pdf = data.pdfs?.find((p) => p.fileSuffix === "16x9");
        if (!pdf) throw new Error("This pack has no 16:9 display signs.");
        return pdfBase64ToBlob(pdf.base64);
      }
    });
  }

  /** Packs grouped by venue: the venue's own pack first, then its rooms'. */
  const profileGroups = useMemo(() => {
    const groups = new Map<string, { venueName: string; packs: VenueSignageProfile[] }>();
    for (const p of profiles) {
      const g = groups.get(p.venueId) ?? { venueName: p.venueName, packs: [] };
      g.packs.push(p);
      groups.set(p.venueId, g);
    }
    return [...groups.values()];
  }, [profiles]);

  const profileSelect = (
    <select
      value={selectedId ?? ""}
      onChange={(e) => {
        const id = e.target.value;
        if (id) selectProfile(id);
      }}
    >
      <option value="">— Select a venue or room —</option>
      {profileGroups.map((g) => (
        <optgroup key={g.venueName + g.packs[0].venueId} label={g.venueName}>
          {g.packs.map((p) => (
            <option key={p.id} value={p.id}>
              {p.roomName ?? `${p.venueName} (whole venue)`}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );

  /* -------------------------------- Previews -------------------------------- */
  const packPreviewProblem = packProblem();
  const packPreviewRequest = packPreviewProblem
    ? null
    : { url: "/api/signage/generate", body: JSON.stringify(packRequestBody()) };
  /** Each sign in the pack once (not its repeat copies), found in the PDF for its paper size. */
  const packPreviewSigns = useMemo<PreviewSign[]>(() => {
    const signs: PreviewSign[] = [];
    const pagesSoFar = new Map<string, number>();
    for (const slot of savedProfile?.slots ?? []) {
      if (slot.count < 1) continue;
      const file = paperSizeFileSuffix(slot.paperSize);
      const before = pagesSoFar.get(file) ?? 0;
      pagesSoFar.set(file, before + slot.count);
      const [width, height] = pdfPageDimensions(slot.paperSize, slot.orientation);
      const paper = PAPER_SIZE_OPTIONS.find((o) => o.value === slot.paperSize)?.label ?? slot.paperSize;
      const copies = slot.count > 1 ? ` · ${slot.count} copies` : "";
      signs.push({ label: `${paper} ${slot.orientation} · ${labelForArrow(slot.arrow)}${copies}`, file, pageNumber: before + 1, width, height });
    }
    return signs;
  }, [savedProfile]);

  const adhocPreviewProblem = adhocProblem();
  const adhocPreviewRequest = adhocPreviewProblem
    ? null
    : { url: "/api/signage/generate", body: JSON.stringify(adhocRequestBody(adhocPaper)) };
  const [adhocPageW, adhocPageH] = pdfPageDimensions(adhocPaper, adhocOrientation);
  const adhocPreviewSigns: PreviewSign[] = [{ label: "", file: "", pageNumber: 1, width: adhocPageW, height: adhocPageH }];

  /* ------------------------------ Sign pack tab ----------------------------- */
  const packTab = packsFailed && !profiles.length ? (
    <Section>
      <div className="empty-state">
        <span className="empty-state-icon">
          <Signpost size={20} aria-hidden />
        </span>
        <div>
          <strong>Couldn&apos;t load sign packs</strong>
          <div>Check your connection, then try again.</div>
        </div>
        <button type="button" className="btn-primary" onClick={() => void loadProfiles()}>
          Try again
        </button>
      </div>
    </Section>
  ) : !profiles.length ? (
    <Section>
      <div className="empty-state">
        <span className="empty-state-icon">
          <Signpost size={20} aria-hidden />
        </span>
        <div>
          <strong>No sign packs yet</strong>
          <div>A sign pack lists the signs a venue or one of its rooms needs. Set one up once in Venues, then print it for any event.</div>
        </div>
        <Link href="/venues" className="btn btn-primary">
          Go to Venues
        </Link>
      </div>
    </Section>
  ) : (
    <div className="general-sign-layout">
      <Section
        title="Print a sign pack"
        description="Every sign in the venue's or room's sign pack, branded for this event. You get one PDF per paper size, ready for tray selection."
      >
        <div className="stack">
          <div className="form-grid">
            <Field label="Sign pack" as="div" className="span-all field--half">
              <div className="row" style={{ flexWrap: "nowrap" }}>
                {profileSelect}
                {selectedId ? (
                  <Link
                    className="btn btn-ghost"
                    href={
                      savedProfile?.roomId
                        ? `/venues/${encodeURIComponent(savedProfile.venueId)}#room-${encodeURIComponent(savedProfile.roomId)}`
                        : `/venues/${encodeURIComponent(savedProfile?.venueId ?? selectedId)}#sign-pack`
                    }
                  >
                    Edit pack
                  </Link>
                ) : null}
              </div>
            </Field>
            <Field label="Event name" hint={TITLE_BREAK_HINT}>
              <TitleInput value={packEventName} maxLength={limits.MAX_EVENT_NAME_CHARS} onChange={setPackEventName} placeholder="e.g. Smith Wedding" />
            </Field>
            <Field label={<>Event date <span className="optional">(optional)</span></>}>
              <input
                value={packEventDate}
                maxLength={limits.MAX_SIGNAGE_EVENT_DATE_CHARS}
                onChange={(e) => setPackEventDate(e.target.value)}
                placeholder="e.g. Saturday 20 June 2026"
              />
            </Field>
          </div>

          {savedProfile ? <PackSummary slots={savedProfile.slots} /> : null}

          <Disclosure label="Customise venue and room lines, colours and logos for this event">
            <div className="stack">
              <div className="form-grid">
                <Field label="Venue line">
                  <input
                    value={packVenueOverride}
                    maxLength={limits.MAX_SIGNAGE_VENUE_LABEL_CHARS}
                    onChange={(e) => setPackVenueOverride(e.target.value)}
                    placeholder={savedProfile?.defaultVenueLabel ? `Pack: ${savedProfile.defaultVenueLabel}` : "Pack default (none)"}
                  />
                </Field>
                <Field label="Room line">
                  <input
                    value={packSubVenueOverride}
                    maxLength={limits.MAX_SIGNAGE_VENUE_LABEL_CHARS}
                    onChange={(e) => setPackSubVenueOverride(e.target.value)}
                    placeholder={
                      savedProfile?.defaultSubVenueLabel ? `Pack: ${savedProfile.defaultSubVenueLabel}` : "Pack default (none)"
                    }
                  />
                </Field>
              </div>
              <div className="stack stack--sm">
                <Switch
                  checked={packOverrideTheme}
                  onChange={(checked) => {
                    setPackOverrideTheme(checked);
                    if (checked && savedProfile) {
                      setPackPrimary(savedProfile.theme.primaryColor);
                      setPackAccent(savedProfile.theme.accentColor);
                      setPackText(savedProfile.theme.textColor);
                    }
                  }}
                  label="Use different colours for this event"
                />
                {packOverrideTheme ? (
                  <div className="color-row">
                    <ColorField label="Primary" value={packPrimary} onChange={setPackPrimary} />
                    <ColorField label="Accent" value={packAccent} onChange={setPackAccent} />
                    <ColorField label="Text" value={packText} onChange={setPackText} />
                  </div>
                ) : null}
              </div>
              <div className="form-grid">
                <LogoPicker
                  title="Venue logo"
                  items={venueLogos}
                  value={packVenueKey}
                  onChange={setPackVenueKey}
                  emptyOption={{ label: "Venue default", value: "" }}
                  secondaryEmptyOption={{ label: "No logo", value: SIGNAGE_LOGO_NONE_SENTINEL }}
                  disabled={!logosConfigured || busy}
                />
                <LogoPicker
                  title="Client logo"
                  items={clientLogos}
                  value={packClientKey}
                  onChange={setPackClientKey}
                  emptyOption={{ label: "Venue default", value: "" }}
                  secondaryEmptyOption={{ label: "No logo", value: SIGNAGE_LOGO_NONE_SENTINEL }}
                  disabled={!logosConfigured || busy}
                />
              </div>
              <div className="form-grid">
                <SignBackgroundPicker
                  posters={posters}
                  value={packBackground}
                  onChange={setPackBackground}
                  disabled={busy}
                  posterFits={Boolean(savedProfile?.slots.some((slot) => posterFitsSign(slot.paperSize, slot.orientation)))}
                />
              </div>
            </div>
          </Disclosure>
        </div>
        <div className="card-foot card-foot--inset">
          <Segmented value={packOutputFormat} options={FORMAT_OPTIONS} onChange={setPackOutputFormat} aria-label="Output format" />
          {canEdit ? (
            <button
              type="button"
              disabled={busy || !selectedId || !packScreenPages.length}
              title={
                selectedId && !packScreenPages.length
                  ? "This pack has no 16:9 display signs. Add one in Venues to show it on a screen."
                  : "Add this pack's 16:9 signs to a TV's slides"
              }
              onClick={sendPackToScreen}
            >
              <MonitorPlay size={16} aria-hidden />
              Add to screen
            </button>
          ) : null}
          <button type="button" className="btn-primary" disabled={busy || !selectedId} onClick={() => void generatePack()}>
            <Download size={16} aria-hidden />
            {busy ? "Working…" : "Download sign pack"}
          </button>
        </div>
      </Section>
      <SignPreview
        request={packPreviewRequest}
        signs={packPreviewSigns}
        waitingText={packPreviewProblem ?? ""}
      />
    </div>
  );

  /* ----------------------------- Single sign tab ---------------------------- */
  const singleTab = (
    <div className="general-sign-layout">
      <div className="stack">
        <Section title="What the sign says">
          <div className="stack">
            <div className="form-grid form-grid--3">
              <Field label="Event name" hint={TITLE_BREAK_HINT} className="span-2">
                <TitleInput value={adhocEventName} maxLength={limits.MAX_EVENT_NAME_CHARS} onChange={setAdhocEventName} placeholder="e.g. Smith Wedding" />
              </Field>
              <Field label="Arrow" as="div">
                <ArrowSymbolPicker value={adhocArrow} onChange={setAdhocArrow} disabled={busy} aria-label="Arrow" />
              </Field>
              <Field label={<>Venue line <span className="optional">(optional)</span></>}>
                <input
                  value={adhocVenueLine}
                  maxLength={limits.MAX_SIGNAGE_VENUE_LABEL_CHARS}
                  onChange={(e) => setAdhocVenueLine(e.target.value)}
                  placeholder="e.g. The Grand Hotel"
                />
              </Field>
              <Field label={<>Room line <span className="optional">(optional)</span></>}>
                <input
                  value={adhocSubVenueLine}
                  maxLength={limits.MAX_SIGNAGE_VENUE_LABEL_CHARS}
                  onChange={(e) => setAdhocSubVenueLine(e.target.value)}
                  placeholder="e.g. Oak Room"
                />
              </Field>
              <Field label={<>Date line <span className="optional">(optional)</span></>}>
                <input
                  value={adhocEventDate}
                  maxLength={limits.MAX_SIGNAGE_EVENT_DATE_CHARS}
                  onChange={(e) => setAdhocEventDate(e.target.value)}
                  placeholder="e.g. Saturday 20 June"
                />
              </Field>
              {!adhocDual ? (
                <Field
                  label={<>Sign message <span className="optional">(optional)</span></>}
                  hint="Printed in bold above the arrow."
                  className="span-all"
                >
                  <textarea
                    rows={2}
                    value={adhocMessage}
                    maxLength={limits.MAX_SIGNAGE_MESSAGE_CHARS}
                    onChange={(e) => setAdhocMessage(e.target.value)}
                    placeholder="e.g. Please use the left hand entrance"
                  />
                </Field>
              ) : null}
            </div>
            {adhocDual ? (
              <SecondEventBlock
                value={{
                  eventName: adhocEventName2,
                  arrow: adhocSecondaryArrow,
                  arrangement: adhocDualArrangement,
                  venue: adhocSecondaryVenueLine,
                  subVenue: adhocSecondarySubVenueLine,
                  date: adhocSecondaryEventDate
                }}
                onChange={(patch) => {
                  if (patch.eventName !== undefined) setAdhocEventName2(patch.eventName);
                  if (patch.arrow !== undefined) {
                    // Picking "No arrow" for the second event turns the two-event layout off.
                    if (patch.arrow === "none") removeAdhocSecondEvent();
                    else setAdhocSecondaryArrow(patch.arrow);
                  }
                  if (patch.arrangement !== undefined) setAdhocDualArrangement(patch.arrangement);
                  if (patch.venue !== undefined) setAdhocSecondaryVenueLine(patch.venue);
                  if (patch.subVenue !== undefined) setAdhocSecondarySubVenueLine(patch.subVenue);
                  if (patch.date !== undefined) setAdhocSecondaryEventDate(patch.date);
                }}
                onRemove={removeAdhocSecondEvent}
                disabled={busy}
                namePlaceholder="e.g. Evening reception"
                fallbackHint="Blank lines repeat the first event's venue, room and date. Sign messages aren't printed on two-event signs."
              />
            ) : (
              <AddSecondEventButton onClick={() => setAdhocSecondaryArrow("right")} disabled={busy} />
            )}
          </div>
        </Section>

        <Section title="Page and branding">
          <div className="stack">
            <div className="row" style={{ gap: 24 }}>
              <Field label="Paper" as="div">
                <Segmented value={adhocPaper} options={PAPER_OPTIONS} onChange={setAdhocPaper} aria-label="Paper size" />
              </Field>
              <Field label="Orientation" as="div">
                <Segmented value={adhocOrientation} options={ORIENTATION_OPTIONS} onChange={setAdhocOrientation} aria-label="Orientation" />
              </Field>
            </div>
            <Field label="Colours" as="div">
              <div className="color-row">
                <ColorField label="Primary" value={adhocTheme.primaryColor} onChange={(v) => setAdhocTheme((t) => ({ ...t, primaryColor: v }))} />
                <ColorField label="Accent" value={adhocTheme.accentColor} onChange={(v) => setAdhocTheme((t) => ({ ...t, accentColor: v }))} />
                <ColorField label="Text" value={adhocTheme.textColor} onChange={(v) => setAdhocTheme((t) => ({ ...t, textColor: v }))} />
              </div>
            </Field>
            <div className="form-grid">
              <LogoPicker
                title="Venue logo"
                items={venueLogos}
                value={adhocVenueKey}
                onChange={setAdhocVenueKey}
                emptyOption={{ label: "None", value: "" }}
                disabled={!logosConfigured || busy}
              />
              <LogoPicker
                title="Client logo"
                items={clientLogos}
                value={adhocClientKey}
                onChange={setAdhocClientKey}
                emptyOption={{ label: "None", value: "" }}
                disabled={!logosConfigured || busy}
              />
              <SignBackgroundPicker
                posters={posters}
                value={adhocBackground}
                onChange={setAdhocBackground}
                disabled={busy}
                posterFits={posterFitsSign(adhocPaper, adhocOrientation)}
              />
            </div>
          </div>
          <div className="card-foot card-foot--inset">
            <Segmented value={adhocOutputFormat} options={FORMAT_OPTIONS} onChange={setAdhocOutputFormat} aria-label="Output format" />
            {canEdit ? (
              <button
                type="button"
                disabled={busy}
                title={adhocPaper === "16:9" ? "Add this sign to a TV's slides" : "Add this sign to a TV's slides (drawn as a 16:9 display sign)"}
                onClick={sendAdhocToScreen}
              >
                <MonitorPlay size={16} aria-hidden />
                Add to screen
              </button>
            ) : null}
            <button type="button" className="btn-primary" disabled={busy} onClick={() => void generateAdhoc()}>
              <Download size={16} aria-hidden />
              {busy ? "Working…" : "Download sign"}
            </button>
          </div>
        </Section>
      </div>
      <SignPreview request={adhocPreviewRequest} signs={adhocPreviewSigns} waitingText={adhocPreviewProblem ?? ""} />
    </div>
  );

  return (
    <main className="page">
      <PageHeader
        title="Event signage"
        description={
          <>
            Print a venue&apos;s full sign pack in one go, or make a one-off sign. Sign packs are set up in{" "}
            <Link className="text-link" href="/venues">Venues</Link>. To show signs on TVs, see{" "}
            <Link className="text-link" href="/signage/digital">Digital signage</Link>.
          </>
        }
      />

      {event ? (
        <div className="event-bar">
          <CalendarDays size={14} aria-hidden />
          <span>
            Filled in from{" "}
            <Link className="text-link" href={`/events/${encodeURIComponent(event.id)}`}>
              {event.name}
            </Link>
            . Signs aren&apos;t saved: come back from the event to print them again.
          </span>
        </div>
      ) : null}

      {/* Errors float bottom-right, as on the other tools, so they are seen wherever the page is scrolled. */}
      <Toasts>
        {error ? (
          <Callout tone="error" onDismiss={() => setError("")}>
            {error}
          </Callout>
        ) : null}
      </Toasts>
      {notice ? (
        <Callout onDismiss={() => setNotice("")}>{notice}</Callout>
      ) : null}
      {!loading && !logosConfigured ? (
        <Callout tone="warning">
          Logo storage (R2) isn&apos;t configured, so logos are unavailable. You can still print signs with colours and
          arrows. See <code>.env.example</code>.
        </Callout>
      ) : null}

      <Tabs<SignageTab>
        value={tab}
        onChange={setTab}
        aria-label="Signage mode"
        tabs={[
          { value: "pack", label: "Sign pack" },
          { value: "single", label: "Single sign" },
          { value: "general", label: "General sign" }
        ]}
      />

      {loading ? (
        <p className="text-muted">Loading…</p>
      ) : tab === "pack" ? (
        packTab
      ) : tab === "single" ? (
        singleTab
      ) : null}
      {!loading && generalVisited ? (
        <div hidden={tab !== "general"}>
          <GeneralSignTab venueLogos={venueLogos} clientLogos={clientLogos} logosConfigured={logosConfigured} posters={posters} />
        </div>
      ) : null}
      {sendDialog ? (
        <SendToScreenDialog
          title={sendDialog.title}
          pages={sendDialog.pages}
          loadPdf={sendDialog.loadPdf}
          onClose={() => setSendDialog(null)}
        />
      ) : null}
    </main>
  );
}
