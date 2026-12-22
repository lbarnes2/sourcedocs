"use client";

import { EditOnly, useAccess } from "@/app/components/CurrentUser";
import { savedLabel } from "@/lib/format/savedLabel";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Camera, ChevronDown, ChevronsDownUp, ChevronsUpDown, Combine, Copy, FileText, GripVertical, LayoutGrid, ListPlus, Map as MapIcon, Merge, NotebookText, Plus, Printer, Save, Signpost, Trash2, TriangleAlert } from "lucide-react";
import { type DragEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { LogoPicker, type LogoPickerItem } from "@/app/components/LogoPicker";
import { Callout, Field, Modal, Section, Segmented, Toasts } from "@/app/components/ui";
import { useLeaveGuard } from "@/app/components/useLeaveGuard";
import { RoomThumb, templateSizeText } from "@/app/floorplans/RoomThumb";
import { SignPackEditor, newSignagePack } from "@/app/signage/SignPackEditor";
import { templateOf } from "@/lib/floorplans/venueRooms";
import { readResponseError } from "@/lib/http/readError";
import { MAX_ROOM_PHOTOS, MAX_VENUE_PHOTOS } from "@/lib/venues/photoFile";
import { deleteVenue, fetchVenue, fetchVenues, saveVenueDetails } from "@/lib/venues/client";
import { mergeVenueEdits } from "@/lib/venues/mergeEdits";
import { BUILTIN_ROOM_FIELD_LABELS, BUILTIN_VENUE_FIELD_LABELS, fieldLabelSuggestions, roomFieldLabels, venueFieldLabels } from "@/lib/venues/fieldLabels";
import type { AppSettings } from "@/types/appSettings";
import type { Venue, VenueDetailsUpdate, VenueField, VenueRoom, VenueRoomDetails, VenueSignagePack } from "@/types";
import { PrintSummaryDialog } from "../PrintSummaryDialog";
import { VenueFieldsEditor } from "../VenueFieldsEditor";
import { VenuePhotos } from "../VenuePhotos";

type RoomDraft = VenueRoomDetails & { copyOf?: string };
type Draft = Omit<VenueDetailsUpdate, "rooms"> & { rooms: RoomDraft[] };

/** The editable part of a venue, in a fixed shape so drafts compare reliably. */
function draftOf(v: Venue): Draft {
  return {
    name: v.name,
    logoKey: v.logoKey ?? null,
    address: v.address ?? "",
    phone: v.phone ?? "",
    email: v.email ?? "",
    notes: v.notes ?? "",
    fields: v.fields,
    photos: v.photos ?? [],
    rooms: v.rooms.map((r) => ({ id: r.id, name: r.name, notes: r.notes ?? "", fields: r.fields, photos: r.photos ?? [] }))
  };
}

const json = (value: unknown) => JSON.stringify(value ?? null);

/** Where a sign pack sits on this page: the venue itself, or a room (by id). */
const VENUE_SLOT = "venue";
const PACK_DRAG_TYPE = "application/x-venue-sign-pack";

/**
 * Picking another venue to merge into this one. As a venue, its rooms join this one and `packTo` says
 * where its own sign pack goes; as a room, it becomes a new room or folds into `room` (a room id).
 */
type MergeForm = { sourceId: string; packTo: string; as: "venue" | "room"; room: string; keepRoomPack: boolean };
const NEW_ROOM = "new";

/** One venue: its details and custom fields, its rooms, and each tool's section (sign pack, floor plans). */
const SAME_NAME_HINT = "Another room in this venue has the same name. That's allowed, but they'll be hard to tell apart.";

/** The start of a long note, for a tooltip. */
function shortText(text: string, max = 120): string {
  const flat = text.trim().replace(/\s+/g, " ");
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

export default function VenueDetailPage() {
  const { canEdit } = useAccess();
  const { venueId } = useParams<{ venueId: string }>();
  const router = useRouter();

  const [venue, setVenue] = useState<Venue | null>(null);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pack, setPack] = useState<VenueSignagePack | null>(null);
  /** Each room's sign pack (null: none), by room id. */
  const [roomPacks, setRoomPacks] = useState<Record<string, VenueSignagePack | null>>({});
  /** A section to bring into view once the venue has rendered (from a link such as #sign-pack or #room-<id>). */
  const [scrollTo, setScrollTo] = useState<string | null>(null);
  /** Rooms shown in full; the rest are one line each. New rooms open; saved ones start closed. */
  const [openRooms, setOpenRooms] = useState<Set<string>>(() => new Set());
  /** Packs whose editor is open: room ids, or VENUE_SLOT for the venue's own. */
  const [openPacks, setOpenPacks] = useState<Set<string>>(() => new Set());
  const [others, setOthers] = useState<Venue[]>([]);
  /** The pack being dragged, and the place it's over. */
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropOver, setDropOver] = useState<string | null>(null);
  const [merge, setMerge] = useState<MergeForm | null>(null);
  const [printing, setPrinting] = useState(false);
  /** Folding one of this venue's rooms into another. */
  const [roomMerge, setRoomMerge] = useState<{ fromId: string; intoId: string } | null>(null);
  const [venueLogos, setVenueLogos] = useState<LogoPickerItem[]>([]);
  const [clientLogos, setClientLogos] = useState<LogoPickerItem[]>([]);
  const [logosConfigured, setLogosConfigured] = useState(false);
  /** Labels to suggest first, from Settings (empty until they load; the built-in ones if they can't). */
  const [labelLists, setLabelLists] = useState<{ venue: string[]; room: string[] }>({ venue: [], room: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  /** `sent`: the draft that was saved. Anything changed since (a photo that finished uploading) stays, unsaved. */
  function adopt(v: Venue, sent?: Draft) {
    setVenue(v);
    setDraft((d) => {
      const stored = draftOf(v);
      if (!d || !sent || d === sent) return stored;
      const merged = mergeVenueEdits(stored, sent, d);
      const arrived = stored.rooms.filter((r) => ![...sent.rooms, ...d.rooms].some((x) => x.id === r.id));
      return { ...merged, rooms: [...merged.rooms, ...arrived] };
    });
    setPack(v.signage ?? null);
    setRoomPacks(Object.fromEntries(v.rooms.map((r) => [r.id, r.signage ?? null])));
  }

  useEffect(() => {
    let cancelled = false;
    fetchVenue(venueId)
      .then((v) => {
        if (cancelled) return;
        adopt(v);
        const hash = window.location.hash.slice(1);
        if (hash.startsWith("room-")) {
          setOpenPacks(new Set([hash.slice("room-".length)]));
          setOpenRooms(new Set([hash.slice("room-".length)]));
        }
        if (hash === "sign-pack") setOpenPacks(new Set([VENUE_SLOT]));
        if (hash) setScrollTo(hash);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Could not load the venue.");
      });
    fetchVenues()
      .then((list) => !cancelled && setOthers(list.filter((v) => v.id !== venueId)))
      .catch(() => undefined);
    void fetch("/api/settings")
      .then(async (res) => (res.ok ? ((await res.json()) as AppSettings) : null))
      .catch(() => null)
      .then((settings) => {
        if (cancelled) return;
        setLabelLists(
          settings
            ? { venue: venueFieldLabels(settings), room: roomFieldLabels(settings) }
            : { venue: BUILTIN_VENUE_FIELD_LABELS, room: BUILTIN_ROOM_FIELD_LABELS }
        );
      });
    void Promise.all([fetch("/api/logos/venue"), fetch("/api/logos/client")])
      .then(async ([vr, cr]) => {
        const vj = vr.ok ? await vr.json() : { configured: false, items: [] };
        const cj = cr.ok ? await cr.json() : { configured: false, items: [] };
        if (cancelled) return;
        setVenueLogos(vj.items ?? []);
        setClientLogos(cj.items ?? []);
        setLogosConfigured(Boolean(vj.configured));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [venueId]);

  useEffect(() => {
    if (!scrollTo || !venue) return;
    // After the venue's sections are on the page (and after the router's own scroll on navigation).
    const timer = window.setTimeout(() => {
      document.getElementById(scrollTo)?.scrollIntoView({ block: "start" });
      setScrollTo(null);
    }, 50);
    return () => window.clearTimeout(timer);
  }, [scrollTo, venue]);

  const detailsDirty = Boolean(venue && draft && json(draft) !== json(draftOf(venue)));
  const packDirty = Boolean(venue && json(pack) !== json(venue.signage ?? null));
  /** Rooms (as drafted) whose sign pack differs from what's stored. */
  const roomPacksDirty = (against: Venue) =>
    (draft?.rooms ?? []).filter((r) => json(roomPacks[r.id] ?? null) !== json(against.rooms.find((x) => x.id === r.id)?.signage ?? null));
  const dirty = detailsDirty || packDirty || Boolean(venue && roomPacksDirty(venue).length);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const venueSuggestions = useMemo(
    () => fieldLabelSuggestions(others.flatMap((v) => v.fields.map((f) => f.label)), labelLists.venue, draft?.fields.map((f) => f.label) ?? []),
    [others, draft?.fields, labelLists.venue]
  );
  const usedRoomLabels = useMemo(
    () => [...others, ...(venue ? [venue] : [])].flatMap((v) => v.rooms.flatMap((r) => r.fields.map((f) => f.label))),
    [others, venue]
  );

  /** Save whatever changed. Returns the saved venue, or null if saving failed. */
  async function save(): Promise<Venue | null> {
    if (!venue || !draft) return null;
    if (!draft.name.trim()) {
      setError("Give the venue a name.");
      return null;
    }
    if (draft.rooms.some((r) => !r.name.trim())) {
      setOpenRooms((s) => new Set([...s, ...draft.rooms.filter((r) => !r.name.trim()).map((r) => r.id)]));
      setError("Give every room a name.");
      return null;
    }
    setBusy(true);
    setError("");
    try {
      let saved = venue;
      if (detailsDirty) {
        const kept = new Set(draft.rooms.map((r) => r.id));
        const removedRoomIds = venue.rooms.filter((r) => !kept.has(r.id)).map((r) => r.id);
        // Rooms added here say so: a room the page knew that's gone from the store (combined or merged in
        // another tab) isn't brought back as an empty room.
        const known = new Set(venue.rooms.map((r) => r.id));
        saved = await saveVenueDetails(venue.id, {
          ...draft,
          rooms: draft.rooms.map((r) => (known.has(r.id) ? r : { ...r, added: true })),
          removedRoomIds,
          base: draftOf(venue)
        });
      }
      if (packDirty) {
        const res = await fetch(`/api/signage/venues/${encodeURIComponent(venue.id)}`, {
          method: pack ? "PUT" : "DELETE",
          headers: { "Content-Type": "application/json" },
          ...(pack ? { body: JSON.stringify(pack) } : {})
        });
        if (!res.ok) throw new Error(await readResponseError(res, "Could not save the sign pack."));
        saved = ((await res.json()) as { venue: Venue }).venue;
      }
      // Room packs go after the details, so rooms added in this save exist first.
      for (const room of roomPacksDirty(saved)) {
        const roomPack = roomPacks[room.id] ?? null;
        const res = await fetch(`/api/signage/venues/${encodeURIComponent(venue.id)}?room=${encodeURIComponent(room.id)}`, {
          method: roomPack ? "PUT" : "DELETE",
          headers: { "Content-Type": "application/json" },
          ...(roomPack ? { body: JSON.stringify(roomPack) } : {})
        });
        if (!res.ok) throw new Error(await readResponseError(res, `Could not save the sign pack for ${room.name}.`));
        saved = ((await res.json()) as { venue: Venue }).venue;
      }
      adopt(saved, draft);
      setNotice("Saved.");
      return saved;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the venue.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  function clearMessages() {
    setNotice("");
    setError("");
  }

  /** Done on a photo's annotations saves the venue, so they aren't lost if the tab is closed on a site visit. */
  async function saveAnnotations() {
    if (!dirty || (await save())) return;
    setError((e) => `${e.replace(/[.\s]*$/, ".")} Your annotations are still on this page: use Save venue to try again.`);
  }

  async function remove() {
    if (!venue) return;
    const plans = venue.rooms.filter((r) => r.floorplan).length;
    const packs = venue.rooms.filter((r) => r.signage).length + (venue.signage ? 1 : 0);
    const parts = [
      venue.rooms.length ? `${venue.rooms.length} room${venue.rooms.length === 1 ? "" : "s"}` : "",
      plans ? `${plans} floor plan${plans === 1 ? "" : "s"}` : "",
      packs ? `${packs} sign pack${packs === 1 ? "" : "s"}` : ""
    ].filter(Boolean);
    const what = parts.length ? ` with ${parts.join(", ").replace(/, ([^,]*)$/, " and $1")}` : "";
    if (!window.confirm(`Delete ${venue.name}${what}? Plans already made from its rooms keep their copy. This can't be undone.`)) return;
    setBusy(true);
    try {
      await deleteVenue(venue.id);
      router.push("/venues");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the venue.");
      setBusy(false);
    }
  }

  /**
   * Leaving for another page saves first (after asking), so nothing is lost and a new room exists before
   * its floor plan is drawn.
   */
  async function leaveTo(href: string, mustSave = false) {
    if (dirty || mustSave) {
      if (!mustSave && !window.confirm("Save your changes to this venue and carry on?")) return;
      if (!(await save())) return;
    }
    router.push(href);
  }

  // Any link out of the page (the sidebar, breadcrumbs, printing signs) asks to save first, as the editors do.
  useLeaveGuard(dirty, "Save your changes to this venue and carry on?", { busy, save: async () => Boolean(await save()) });

  if (loadError) {
    return (
      <main className="page">
        <Callout tone="error">{loadError}</Callout>
        <p>
          <Link className="text-link" href="/venues">
            Back to venues
          </Link>
        </p>
      </main>
    );
  }
  if (!venue || !draft) {
    return (
      <main className="page">
        <p className="text-muted">Loading…</p>
      </main>
    );
  }

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const setRoom = (id: string, patch: Partial<RoomDraft>) =>
    setDraft((d) => (d ? { ...d, rooms: d.rooms.map((r) => (r.id === id ? { ...r, ...patch } : r)) } : d));
  const setFields = (fields: VenueField[]) => set({ fields });

  function addRoom() {
    const id = crypto.randomUUID();
    set({ rooms: [...draft!.rooms, { id, name: "", notes: "", fields: [], photos: [] }] });
    toggleIn(setOpenRooms, id, true);
  }

  function duplicateRoom(room: RoomDraft) {
    const source = room.copyOf ?? room.id;
    const at = draft!.rooms.findIndex((r) => r.id === room.id);
    const copy: RoomDraft = {
      ...room,
      id: crypto.randomUUID(),
      name: `${room.name} (copy)`,
      fields: room.fields.map((f) => ({ ...f, id: crypto.randomUUID() })),
      // The copy shares the original's photos (the images aren't copied).
      photos: room.photos?.map((p) => ({ ...p, id: crypto.randomUUID() })),
      copyOf: source
    };
    set({ rooms: [...draft!.rooms.slice(0, at + 1), copy, ...draft!.rooms.slice(at + 1)] });
    const copiedPack = roomPacks[room.id];
    setRoomPacks((m) => ({ ...m, [copy.id]: copiedPack ? structuredClone(copiedPack) : null }));
    toggleIn(setOpenRooms, copy.id, true);
  }

  function deleteRoom(room: RoomDraft) {
    const stored = venue!.rooms.find((r) => r.id === room.id);
    const extras = [stored?.floorplan ? "floor plan" : "", stored?.signage ? "sign pack" : ""].filter(Boolean).join(" and ");
    const typed = room.name.trim() || room.notes?.trim() || room.fields.some((f) => f.value.trim()) || room.photos?.length;
    if (!stored && typed && !window.confirm(`Remove ${room.name.trim() || "this room"}? It hasn't been saved yet, so it can't be brought back.`)) return;
    if (stored && !window.confirm(`Remove ${room.name || "this room"}${extras ? ` and its ${extras}` : ""}? Plans already made from it keep their copy. It goes when you save.`)) return;
    set({ rooms: draft!.rooms.filter((r) => r.id !== room.id) });
  }

  const toggleIn = (setter: typeof setOpenRooms, id: string, open: boolean) =>
    setter((s) => {
      const next = new Set(s);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  const allRoomsOpen = draft.rooms.length > 0 && draft.rooms.every((r) => openRooms.has(r.id));

  /* ---------- moving sign packs ---------- */

  const packAt = (slot: string) => (slot === VENUE_SLOT ? pack : (roomPacks[slot] ?? null));
  const slotName = (slot: string) =>
    slot === VENUE_SLOT ? "the whole venue" : draft!.rooms.find((r) => r.id === slot)?.name.trim() || "an unnamed room";

  /** Move a pack to another place; if there's already one there, the two swap. Saved with the venue. */
  function movePack(from: string, to: string) {
    if (from === to) return;
    const moving = packAt(from);
    if (!moving) return;
    const displaced = packAt(to);
    const put = (slot: string, p: VenueSignagePack | null, m: Record<string, VenueSignagePack | null>) => {
      if (slot === VENUE_SLOT) setPack(p);
      else m[slot] = p;
    };
    // A room line that only names one of this venue's rooms would follow the pack to the wrong room:
    // clear it, so a pack arriving in a room prints that room's name.
    const roomNames = new Set(draft!.rooms.map((r) => r.name.trim().toLowerCase()));
    const arriving = (p: VenueSignagePack | null, slot: string) =>
      p && slot !== VENUE_SLOT && p.subVenueLabel && roomNames.has(p.subVenueLabel.trim().toLowerCase())
        ? { ...p, subVenueLabel: undefined }
        : p;
    const next = { ...roomPacks };
    put(to, arriving(moving, to), next);
    put(from, arriving(displaced, from), next);
    setRoomPacks(next);
    if (to !== VENUE_SLOT) setOpenPacks((s) => new Set(s).add(to));
    setNotice(
      displaced
        ? `Swapped the sign packs of ${slotName(from)} and ${slotName(to)}. Save to keep it.`
        : `Moved the sign pack from ${slotName(from)} to ${slotName(to)}. Save to keep it.`
    );
  }

  /** Drop-target props for a place a pack can go. */
  function dropZone(slot: string) {
    return {
      onDragOver: (e: DragEvent) => {
        if (!dragging || dragging === slot || !e.dataTransfer.types.includes(PACK_DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (dropOver !== slot) setDropOver(slot);
      },
      onDragLeave: (e: DragEvent) => {
        if (!(e.currentTarget as Node).contains(e.relatedTarget as Node | null) && dropOver === slot) setDropOver(null);
      },
      onDrop: (e: DragEvent) => {
        const from = e.dataTransfer.getData(PACK_DRAG_TYPE);
        e.preventDefault();
        setDropOver(null);
        setDragging(null);
        if (from) movePack(from, slot);
      },
      "data-drop": dragging && dragging !== slot ? (dropOver === slot ? "over" : "ready") : undefined
    };
  }

  /** The handle to drag a pack by, and a menu that does the same from the keyboard. */
  function packMover(slot: string, handleOnly = false): ReactNode {
    const targets = [VENUE_SLOT, ...draft!.rooms.map((r) => r.id)].filter((t) => t !== slot);
    return (
      <span className="pack-mover">
        <span
          className="pack-drag-handle"
          draggable
          title="Drag onto the venue or another room"
          aria-hidden
          onDragStart={(e) => {
            e.dataTransfer.setData(PACK_DRAG_TYPE, slot);
            e.dataTransfer.effectAllowed = "move";
            setDragging(slot);
          }}
          onDragEnd={() => {
            setDragging(null);
            setDropOver(null);
          }}
        >
          <GripVertical size={15} />
        </span>
        {targets.length && !handleOnly ? (
          <select
            className="pack-move-select"
            value=""
            aria-label="Move this sign pack to"
            onChange={(e) => {
              if (e.target.value) movePack(slot, e.target.value);
            }}
          >
            <option value="">Move to…</option>
            {targets.map((t) => (
              <option key={t} value={t}>
                {t === VENUE_SLOT ? "Whole venue" : slotName(t)}
                {packAt(t) ? " (swap)" : ""}
              </option>
            ))}
          </select>
        ) : null}
      </span>
    );
  }

  /* ---------- merging ---------- */

  const mergeSource = merge ? others.find((v) => v.id === merge.sourceId) ?? null : null;

  /** Rooms the source venue's own pack could go to: rooms in either venue without a pack. */
  function packHomes(source: Venue): { value: string; label: string }[] {
    return [
      // Tagged with the venue each room is in: rooms in different venues can share an id.
      ...venue!.rooms.filter((r) => !r.signage).map((r) => ({ value: `target:${r.id}`, label: r.name })),
      ...source.rooms.filter((r) => !r.signage).map((r) => ({ value: `source:${r.id}`, label: `${r.name} (from ${source.name})` }))
    ];
  }

  function defaultPackTo(source: Venue): string {
    if (!source.signage) return "discard";
    if (!venue!.signage) return VENUE_SLOT;
    return packHomes(source)[0]?.value ?? "discard";
  }

  /** A fresh form for merging `source` in. A venue named like one of this venue's rooms suggests merging it as that room. */
  function mergeFormFor(source: Venue): MergeForm {
    const same = venue!.rooms.find((r) => r.name.trim().toLowerCase() === source.name.trim().toLowerCase());
    return { sourceId: source.id, packTo: defaultPackTo(source), as: same ? "room" : "venue", room: same?.id ?? NEW_ROOM, keepRoomPack: false };
  }

  function openMerge() {
    const first = others[0];
    if (first) setMerge(mergeFormFor(first));
  }

  const mergeRoom = merge?.as === "room" && merge.room !== NEW_ROOM ? venue?.rooms.find((r) => r.id === merge.room) ?? null : null;

  async function submitMerge() {
    if (!merge || !mergeSource || !venue) return;
    const [side, ...rest] = merge.packTo.split(":");
    const packTo =
      merge.packTo === VENUE_SLOT || merge.packTo === "discard"
        ? merge.packTo
        : { roomId: rest.join(":"), from: side === "source" ? ("source" as const) : ("target" as const) };
    const asRoom = merge.as === "room";
    const roomName = mergeRoom?.name ?? mergeSource.name;
    if (
      !window.confirm(
        asRoom
          ? `Merge ${mergeSource.name} into ${venue.name} as the room “${roomName}”? ${mergeSource.name} is deleted. This can't be undone.`
          : `Merge ${mergeSource.name} into ${venue.name}? Its rooms, floor plans and sign packs move here, and ${mergeSource.name} is deleted. This can't be undone.`
      )
    ) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/venues/${encodeURIComponent(venue.id)}/merge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          asRoom
            ? {
                sourceId: mergeSource.id,
                as: "room",
                room: mergeRoom ? { roomId: mergeRoom.id } : NEW_ROOM,
                keepRoomPack: merge.keepRoomPack
              }
            : { sourceId: mergeSource.id, sourcePackTo: packTo }
        )
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Could not merge the venues."));
      const merged = ((await res.json()) as { venue: Venue }).venue;
      adopt(merged);
      setOthers((list) => list.filter((v) => v.id !== mergeSource.id));
      if (asRoom) {
        const landed = mergeRoom ?? merged.rooms.find((r) => !venue.rooms.some((t) => t.id === r.id));
        if (landed) {
          setOpenRooms((set) => new Set(set).add(landed.id));
          setScrollTo(`room-${landed.id}`);
        }
      }
      setNotice(asRoom ? `Merged ${mergeSource.name} into ${venue.name} as the room “${roomName}”.` : `Merged ${mergeSource.name} into ${venue.name}.`);
      setMerge(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not merge the venues.");
    } finally {
      setBusy(false);
    }
  }

  const mergeFrom = roomMerge ? (venue?.rooms.find((r) => r.id === roomMerge.fromId) ?? null) : null;
  const mergeInto = roomMerge ? (venue?.rooms.find((r) => r.id === roomMerge.intoId) ?? null) : null;
  const roomMergeClash =
    mergeFrom && mergeInto
      ? mergeFrom.floorplan && mergeInto.floorplan
        ? "Both rooms have a floor plan. To join two floor plans into one, pick both on the venue map and use Combine."
        : // Sign packs as they are on the page, moves not yet saved included: the merge saves them first.
          roomPacks[mergeFrom.id] && roomPacks[mergeInto.id]
          ? "Both rooms have a sign pack. Move or remove one of them first."
          : ""
      : "";

  /** A room's name as it is on the page, renames not yet saved included. */
  const shownName = (room: { id: string; name: string }) => draft?.rooms.find((r) => r.id === room.id)?.name.trim() || room.name;

  async function submitRoomMerge() {
    if (!venue || !mergeFrom || !mergeInto || roomMergeClash) return;
    const names = { from: shownName(mergeFrom), into: shownName(mergeInto) };
    // Like Combine on the venue map: unsaved changes are saved first, so the merge builds on them.
    if (dirty && !(await save())) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/venues/${encodeURIComponent(venue.id)}/rooms/merge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromId: mergeFrom.id, intoId: mergeInto.id })
      });
      if (!res.ok) throw new Error(await readResponseError(res, "Couldn't merge the rooms."));
      const { venue: merged, roomId } = (await res.json()) as { venue: Venue; roomId: string };
      adopt(merged);
      setOpenRooms((set) => new Set(set).add(roomId));
      setScrollTo(`room-${roomId}`);
      setNotice(`Merged ${names.from} into ${names.into}.`);
      setRoomMerge(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't merge the rooms.");
    } finally {
      setBusy(false);
    }
  }

  const planHref = (roomId: string) => `/floorplans/rooms/${encodeURIComponent(venue.id)}/${encodeURIComponent(roomId)}`;

  return (
    <main className="page page--wide venue-page">
      <header className="page-header">
        <div className="page-header-text">
          <p className="field-hint" style={{ margin: 0 }}>
            <Link className="text-link" href="/venues">
              Venues
            </Link>
          </p>
          <h1>{draft.name.trim() || "Untitled venue"}</h1>
          {venue && Date.parse(venue.updatedAt) > 0 ? (
            <p className="text-muted text-sm">Last saved {savedLabel(venue.updatedAt, venue.updatedBy)}</p>
          ) : null}
        </div>
        <div className="page-header-actions">
          <Link href="/venues" className="btn">
            <ArrowLeft size={15} aria-hidden /> Venues
          </Link>
          <button
            type="button"
            disabled={busy}
            title="An A4 PDF of the venue and its rooms, to hand to a duty manager"
            onClick={() => setPrinting(true)}
          >
            <FileText size={15} aria-hidden /> Print summary
          </button>
          <EditOnly>
            <button type="button" className="btn-primary" disabled={busy || !dirty} onClick={() => void save()}>
              <Save size={15} aria-hidden /> {busy ? "Saving…" : dirty ? "Save venue" : "Saved"}
            </button>
          </EditOnly>
        </div>
      </header>

      <div className="venue-layout">
        <div className="stack">
          <Section title="Details" description="Nothing here is required apart from the name.">
            <fieldset className="fieldset-plain" disabled={!canEdit}>
            <div className="form-grid">
              <Field label="Venue name" className="span-all">
                <input value={draft.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label="Address" className="span-all">
                <textarea rows={3} value={draft.address ?? ""} maxLength={1000} onChange={(e) => set({ address: e.target.value })} />
              </Field>
              <Field label="Phone">
                <input type="tel" value={draft.phone ?? ""} maxLength={100} onChange={(e) => set({ phone: e.target.value })} />
              </Field>
              <Field label="Email">
                <input type="email" value={draft.email ?? ""} maxLength={200} onChange={(e) => set({ email: e.target.value })} />
              </Field>
              <div className="span-all" style={{ maxWidth: 360 }}>
                <LogoPicker
                  title="Venue logo"
                  items={venueLogos}
                  value={draft.logoKey ?? ""}
                  onChange={(key) => set({ logoKey: key || null })}
                  emptyOption={{ label: "No venue logo", value: "" }}
                  disabled={!logosConfigured || busy}
                />
                <span className="field-hint">Used on this venue&apos;s sign packs and on plans made from its rooms.</span>
              </div>
              <Field label="Notes" className="span-all">
                <textarea rows={4} value={draft.notes ?? ""} maxLength={10000} onChange={(e) => set({ notes: e.target.value })} />
              </Field>
            </div>
            </fieldset>
          </Section>

          <Section title="More details" description="Anything else worth keeping: fire alarm tests, where the defibrillator is, who to call.">
            <fieldset className="fieldset-plain" disabled={!canEdit}>
              <VenueFieldsEditor fields={draft.fields} onChange={setFields} suggestions={venueSuggestions} />
            </fieldset>
          </Section>

          <Section title="Photos" description="The entrance, reception, the loading bay: printed on the venue summary. Rooms have photos of their own.">
            <VenuePhotos
              photos={draft.photos ?? []}
              onChange={(change) => setDraft((d) => (d ? { ...d, photos: change(d.photos ?? []) } : d))}
              onOpen={clearMessages}
              onAnnotated={saveAnnotations}
              max={MAX_VENUE_PHOTOS}
              disabled={busy}
              onError={setError}
              readOnly={!canEdit}
            />
          </Section>
        </div>

        <div className="stack">
          <Section
            title="Rooms"
            description="Each room can have its own notes and details, and a floor plan that plans start from."
            actions={
              <>
                {draft.rooms.length > 1 ? (
                  <button
                    type="button"
                    className="btn-sm btn-ghost"
                    onClick={() => setOpenRooms(allRoomsOpen ? new Set() : new Set(draft.rooms.map((r) => r.id)))}
                  >
                    {allRoomsOpen ? <ChevronsDownUp size={14} aria-hidden /> : <ChevronsUpDown size={14} aria-hidden />}
                    {allRoomsOpen ? "Collapse all" : "Expand all"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn-sm"
                  disabled={busy}
                  title="Put the rooms on floors, lined up with each other: draw rooms there, or import them from MazeMap"
                  onClick={() => void leaveTo(`/floorplans/rooms/${encodeURIComponent(venue.id)}/map`)}
                >
                  <MapIcon size={14} aria-hidden /> Venue map
                </button>
                {canEdit ? (
                  <button type="button" className="btn-sm" onClick={addRoom}>
                    <Plus size={14} aria-hidden /> Add room
                  </button>
                ) : null}
              </>
            }
          >
            {draft.rooms.length ? (
              <ul className="venue-rooms">
                {draft.rooms.map((room) => {
                  const stored = venue.rooms.find((r) => r.id === (room.copyOf ?? room.id));
                  const template = stored ? templateOf(stored) : null;
                  const saved = venue.rooms.some((r) => r.id === room.id);
                  const roomPack = roomPacks[room.id] ?? null;
                  const signs = roomPack ? roomPack.slots.reduce((n, sl) => n + sl.count, 0) : 0;
                  const details = room.fields.filter((f) => f.label.trim() || f.value.trim()).length;
                  const isOpen = openRooms.has(room.id);
                  const nameKey = room.name.trim().toLowerCase();
                  // Allowed (a room brought in from MazeMap may share a name for a while), but worth a warning.
                  const sameName = Boolean(nameKey) && draft.rooms.some((r) => r.id !== room.id && r.name.trim().toLowerCase() === nameKey);
                  const toggle = (
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      aria-expanded={isOpen}
                      aria-label={isOpen ? `Collapse ${room.name || "room"}` : `Expand ${room.name || "room"}`}
                      title={isOpen ? "Collapse" : "Expand"}
                      onClick={() => toggleIn(setOpenRooms, room.id, !isOpen)}
                    >
                      <ChevronDown size={16} className={`card-chevron${isOpen ? " card-chevron--open" : ""}`} />
                    </button>
                  );
                  const roomActions = !canEdit ? null : (
                    <>
                      <button type="button" className="icon-btn icon-btn--sm" title="Duplicate room" aria-label={`Duplicate ${room.name || "room"}`} onClick={() => duplicateRoom(room)}>
                        <Copy size={14} />
                      </button>
                      {saved && venue.rooms.length > 1 ? (
                        <button
                          type="button"
                          className="icon-btn icon-btn--sm"
                          title="Merge into another room (say, one brought in from MazeMap)"
                          aria-label={`Merge ${room.name || "room"} into another room`}
                          disabled={busy}
                          onClick={() => setRoomMerge({ fromId: room.id, intoId: venue.rooms.find((r) => r.id !== room.id)!.id })}
                        >
                          <Merge size={14} />
                        </button>
                      ) : null}
                      <button type="button" className="icon-btn icon-btn--sm btn-danger" title="Remove room" aria-label={`Remove ${room.name || "room"}`} onClick={() => deleteRoom(room)}>
                        <Trash2 size={14} />
                      </button>
                    </>
                  );
                  if (!isOpen) {
                    return (
                      <li key={room.id} id={`room-${room.id}`} className="venue-room venue-room--closed pack-drop" {...dropZone(room.id)}>
                        <div className="venue-room-head">
                          {toggle}
                          <button type="button" className="venue-room-title" onClick={() => toggleIn(setOpenRooms, room.id, true)}>
                            {room.name.trim() || <span className="text-muted">Unnamed room</span>}
                          </button>
                          <span className="venue-room-badges">
                            {sameName ? (
                              <span className="badge badge--warning badge--icon" role="img" title={SAME_NAME_HINT} aria-label="Another room has the same name">
                                <TriangleAlert size={12} aria-hidden />
                              </span>
                            ) : null}
                            {template ? (
                              <span className="badge badge--icon" role="img" title={`Floor plan, ${templateSizeText(template)}`} aria-label="Has a floor plan">
                                <LayoutGrid size={12} aria-hidden />
                              </span>
                            ) : null}
                            {roomPack ? (
                              <span
                                className="badge badge--pack"
                                role="group"
                                title={`Sign pack, ${signs} sign${signs === 1 ? "" : "s"}: drag to move it`}
                                aria-label={`Sign pack, ${signs} sign${signs === 1 ? "" : "s"}`}
                              >
                                {packMover(room.id, true)}
                                <Signpost size={12} aria-hidden /> {signs}
                              </span>
                            ) : null}
                            {details ? (
                              <span
                                className="badge badge--icon"
                                role="img"
                                title={`${details} detail${details === 1 ? "" : "s"}: ${room.fields.map((f) => f.label).filter(Boolean).join(", ")}`}
                                aria-label={`${details} detail${details === 1 ? "" : "s"}`}
                              >
                                <ListPlus size={12} aria-hidden /> {details}
                              </span>
                            ) : null}
                            {room.photos?.length ? (
                              <span
                                className="badge badge--icon"
                                role="img"
                                title={`${room.photos.length} photo${room.photos.length === 1 ? "" : "s"}`}
                                aria-label={`${room.photos.length} photo${room.photos.length === 1 ? "" : "s"}`}
                              >
                                <Camera size={12} aria-hidden /> {room.photos.length}
                              </span>
                            ) : null}
                            {room.notes?.trim() ? (
                              <span className="badge badge--icon" role="img" title={`Notes: ${shortText(room.notes)}`} aria-label="Has notes">
                                <NotebookText size={12} aria-hidden />
                              </span>
                            ) : null}
                          </span>
                          {roomActions}
                        </div>
                      </li>
                    );
                  }
                  return (
                    <li key={room.id} id={`room-${room.id}`} className="venue-room pack-drop" {...dropZone(room.id)}>
                      <div className="venue-room-head">
                        {toggle}
                        <input
                          className="venue-room-name"
                          readOnly={!canEdit}
                          value={room.name}
                          maxLength={200}
                          placeholder="Room name"
                          aria-label="Room name"
                          autoFocus={!room.name && !saved && !room.copyOf}
                          onChange={(e) => setRoom(room.id, { name: e.target.value })}
                        />
                        {roomActions}
                      </div>
                      {sameName ? (
                        <p className="field-hint venue-room-warn">
                          <TriangleAlert size={13} aria-hidden /> {SAME_NAME_HINT}
                        </p>
                      ) : null}
                      <div className="venue-room-plan">
                        {template ? (
                          <>
                            <RoomThumb room={template.room} fixtures={template.fixtures} size={72} />
                            <span className="room-card-text">
                              <strong>Floor plan</strong>
                              <span className="field-hint">{templateSizeText(template)}</span>
                              <span className="field-hint">
                                {room.copyOf ? "Copied when you save" : `Version ${template.version}`}
                              </span>
                            </span>
                          </>
                        ) : (
                          <span className="field-hint venue-room-noplan">
                            <LayoutGrid size={14} aria-hidden /> No floor plan yet
                          </span>
                        )}
                        {!room.copyOf && canEdit ? (
                          <button
                            type="button"
                            className="btn-sm venue-room-plan-btn"
                            disabled={busy || !room.name.trim()}
                            title={room.name.trim() ? undefined : "Name the room first"}
                            onClick={() => void leaveTo(planHref(room.id), !saved)}
                          >
                            {template ? "Edit floor plan" : "Draw floor plan"}
                          </button>
                        ) : null}
                      </div>
                      <fieldset className="fieldset-plain stack" disabled={!canEdit}>
                        <Field label={<>Notes <span className="optional">(optional)</span></>}>
                          <textarea rows={2} value={room.notes ?? ""} maxLength={5000} onChange={(e) => setRoom(room.id, { notes: e.target.value })} />
                        </Field>
                        <VenueFieldsEditor
                          fields={room.fields}
                          onChange={(fields) => setRoom(room.id, { fields })}
                          suggestions={fieldLabelSuggestions(usedRoomLabels, labelLists.room, room.fields.map((f) => f.label))}
                          addLabel="Add a room detail"
                        />
                      </fieldset>
                      <VenuePhotos
                        compact
                        photos={room.photos ?? []}
                        onChange={(change) =>
                          setDraft((d) => (d ? { ...d, rooms: d.rooms.map((r) => (r.id === room.id ? { ...r, photos: change(r.photos ?? []) } : r)) } : d))
                        }
                        onOpen={clearMessages}
                        onAnnotated={saveAnnotations}
                        max={MAX_ROOM_PHOTOS}
                        disabled={busy}
                        onError={setError}
                        readOnly={!canEdit}
                      />
                      <SignPackPanel
                        mover={packMover(room.id)}
                        printHref={`/signage?venue=${encodeURIComponent(`${venue.id}/${room.id}`)}`}
                        roomName={room.name.trim()}
                        pack={roomPack}
                        stored={venue.rooms.find((r) => r.id === room.id)?.signage ?? null}
                        open={openPacks.has(room.id)}
                        onOpen={(open) => toggleIn(setOpenPacks, room.id, open)}
                        onChange={(next) => setRoomPacks((m) => ({ ...m, [room.id]: next }))}
                        newPack={() => newSignagePack(draft.name, pack)}
                        clientLogos={clientLogos}
                        logosConfigured={logosConfigured}
                        busy={busy}
                        canEdit={canEdit}
                      />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-muted" style={{ margin: 0 }}>
                No rooms yet. Add the rooms you use here to keep their details and draw their floor plans.
              </p>
            )}
          </Section>

          <Section
            id="sign-pack"
            title="Venue sign pack"
            description="Signs for the venue as a whole, printed from Signage. Rooms can have their own packs too, under each room."
          >
            <div className="pack-drop" {...dropZone(VENUE_SLOT)}>
              <SignPackPanel
                mover={packMover(VENUE_SLOT)}
                printHref={`/signage?venue=${encodeURIComponent(venue.id)}`}
                pack={pack}
                stored={venue.signage ?? null}
                open={openPacks.has(VENUE_SLOT)}
                onOpen={(open) => toggleIn(setOpenPacks, VENUE_SLOT, open)}
                onChange={setPack}
                newPack={() => newSignagePack(draft.name)}
                emptyHint={dragging ? "Drop a room's pack here" : "No venue sign pack"}
                clientLogos={clientLogos}
                logosConfigured={logosConfigured}
                busy={busy}
                canEdit={canEdit}
              />
            </div>
          </Section>

          {canEdit ? (
          <div className="row row--end">
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={busy || dirty || !others.length}
              title={dirty ? "Save your changes first" : others.length ? undefined : "There are no other venues"}
              onClick={openMerge}
            >
              <Combine size={14} aria-hidden /> Merge another venue into this one…
            </button>
            <button type="button" className="btn-ghost btn-danger btn-sm" disabled={busy} onClick={() => void remove()}>
              <Trash2 size={14} aria-hidden /> Delete venue
            </button>
          </div>
          ) : null}
        </div>
      </div>

      {printing ? (
        <PrintSummaryDialog
          venue={venue}
          rooms={draft.rooms.map((r) => ({
            id: r.id,
            name: r.name,
            hasPlan: Boolean(venue.rooms.find((x) => x.id === (r.copyOf ?? r.id))?.floorplan),
            // A copy starts off the map; a room's place counts only on a floor the venue still has.
            onMap: Boolean(
              !r.copyOf &&
                venue.floorplan?.floors.some((f) => f.id === venue.rooms.find((x) => x.id === r.id)?.floorplan?.mapPosition?.floorId)
            ),
            photos: r.photos?.length ?? 0
          }))}
          venuePhotos={draft.photos?.length ?? 0}
          dirty={dirty}
          beforePrint={save}
          onClose={() => setPrinting(false)}
        />
      ) : null}

      {roomMerge && mergeFrom ? (
        <Modal
          title={`Merge ${shownName(mergeFrom)} into another room`}
          onClose={() => setRoomMerge(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setRoomMerge(null)}>
                Cancel
              </button>
              <button type="button" className="btn-primary" disabled={busy || !mergeInto || Boolean(roomMergeClash)} onClick={() => void submitRoomMerge()}>
                {busy ? "Merging…" : "Merge rooms"}
              </button>
            </>
          }
        >
          <div className="stack">
            <Field label="Merge into">
              <select value={roomMerge.intoId} onChange={(e) => setRoomMerge({ ...roomMerge, intoId: e.target.value })} autoFocus>
                {venue.rooms
                  .filter((r) => r.id !== mergeFrom.id)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {shownName(r)}
                      {r.floorplan ? " · floor plan" : ""}
                      {roomPacks[r.id] ? " · sign pack" : ""}
                    </option>
                  ))}
              </select>
            </Field>
            {roomMergeClash ? (
              <Callout tone="warning">{roomMergeClash}</Callout>
            ) : mergeInto ? (
              <p className="field-hint" style={{ margin: 0 }}>
                One room called “{shownName(mergeInto)}”
                {mergeFrom.floorplan || mergeInto.floorplan
                  ? `, with ${mergeFrom.floorplan ? `${shownName(mergeFrom)}'s` : "its"} floor plan`
                  : ""}
                {roomPacks[mergeFrom.id] || roomPacks[mergeInto.id] ? ` and ${roomPacks[mergeFrom.id] ? `${shownName(mergeFrom)}'s` : "its"} sign pack` : ""}. Notes and
                details are combined, and {shownName(mergeFrom)} goes. This can&apos;t be undone.
              </p>
            ) : null}
            {dirty ? (
              <p className="field-hint" style={{ margin: 0 }}>
                Your other changes to this venue are saved first.
              </p>
            ) : null}
          </div>
        </Modal>
      ) : null}

      {merge ? (
        <Modal
          title={`Merge a venue into ${venue.name}`}
          onClose={() => setMerge(null)}
          footer={
            <>
              <button type="button" onClick={() => setMerge(null)}>
                Cancel
              </button>
              <button type="button" className="btn-primary" disabled={busy || !mergeSource} onClick={() => void submitMerge()}>
                <Combine size={15} aria-hidden /> Merge
              </button>
            </>
          }
        >
          <div className="stack">
            <Field label="Venue to merge in">
              <select
                value={merge.sourceId}
                onChange={(e) => {
                  const next = others.find((v) => v.id === e.target.value);
                  if (next) setMerge(mergeFormFor(next));
                }}
              >
                {others.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </Field>
            {mergeSource ? (
              <Field label={`Merge ${mergeSource.name} in as`}>
                <Segmented
                  value={merge.as}
                  onChange={(as) => setMerge({ ...merge, as })}
                  aria-label="Merge as"
                  options={[
                    { value: "venue", label: "Part of this venue", title: `Its rooms join ${venue.name}` },
                    { value: "room", label: `A room of ${venue.name}`, title: `${mergeSource.name} becomes one of ${venue.name}'s rooms` }
                  ]}
                />
              </Field>
            ) : null}
            {mergeSource && merge.as === "room" ? (
              <>
                <Field label="Room">
                  <select value={merge.room} onChange={(e) => setMerge({ ...merge, room: e.target.value, keepRoomPack: false })}>
                    <option value={NEW_ROOM}>New room: {mergeSource.name}</option>
                    {venue.rooms.length ? (
                      <optgroup label={`Merge into one of ${venue.name}'s rooms`}>
                        {venue.rooms.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </select>
                </Field>
                {mergeSource.signage && mergeRoom?.signage ? (
                  <Field label="Sign pack" hint={`${mergeRoom.name} already has a sign pack; the other one isn't kept.`}>
                    <select
                      value={merge.keepRoomPack ? "keep" : "source"}
                      onChange={(e) => setMerge({ ...merge, keepRoomPack: e.target.value === "keep" })}
                    >
                      <option value="source">Use {mergeSource.name}&apos;s sign pack</option>
                      <option value="keep">Keep {mergeRoom.name}&apos;s own sign pack</option>
                    </select>
                  </Field>
                ) : null}
                <RoomMergeSummary source={mergeSource} target={venue} room={mergeRoom} />
              </>
            ) : null}
            {mergeSource && merge.as === "venue" ? (
              <>
                <MergeSummary source={mergeSource} target={venue} />
                {mergeSource.signage ? (
                  <Field
                    label={`${mergeSource.name}'s venue sign pack goes to`}
                    hint={
                      merge.packTo === VENUE_SLOT && venue.signage
                        ? `This replaces ${venue.name}'s own venue sign pack.`
                        : "You can drag packs between the venue and its rooms afterwards."
                    }
                  >
                    <select value={merge.packTo} onChange={(e) => setMerge({ ...merge, packTo: e.target.value })}>
                      <option value={VENUE_SLOT}>
                        {venue.name} (whole venue){venue.signage ? " — replaces its pack" : ""}
                      </option>
                      {packHomes(mergeSource).map((h) => (
                        <option key={h.value} value={h.value}>
                          {h.label}
                        </option>
                      ))}
                      <option value="discard">Don&apos;t keep it</option>
                    </select>
                  </Field>
                ) : null}
              </>
            ) : null}
          </div>
        </Modal>
      ) : null}

      <Toasts>
        {error ? (
          <Callout tone="error" onDismiss={() => setError("")}>
            {error}
          </Callout>
        ) : null}
        {notice && !error ? (
          <Callout onDismiss={() => setNotice("")}>
            {notice}
          </Callout>
        ) : null}
      </Toasts>
    </main>
  );
}

/**
 * A sign pack, the venue's or a room's: a one-line summary that opens into the pack editor. Without a
 * pack, a line offering to set one up.
 */
function SignPackPanel({
  mover,
  printHref,
  roomName,
  pack,
  stored,
  open,
  onOpen,
  onChange,
  newPack,
  emptyHint = "No sign pack",
  clientLogos,
  logosConfigured,
  busy,
  canEdit
}: {
  /** Drag handle and "Move to…" menu, shown once there's a pack. */
  mover: ReactNode;
  printHref: string;
  /** Set for a room's pack: its room line prints this when left blank. */
  roomName?: string;
  pack: VenueSignagePack | null;
  stored: VenueSignagePack | null;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChange: (pack: VenueSignagePack | null) => void;
  newPack: () => VenueSignagePack;
  emptyHint?: string;
  clientLogos: LogoPickerItem[];
  logosConfigured: boolean;
  busy: boolean;
  /** Viewers see the pack and can print it, but not set one up, change or move it. */
  canEdit: boolean;
}) {
  if (!pack && !canEdit) {
    return (
      <div className="venue-room-pack">
        <span className="field-hint venue-room-noplan">
          <Signpost size={14} aria-hidden /> No sign pack
        </span>
      </div>
    );
  }
  if (!pack) {
    return (
      <div className="venue-room-pack">
        <span className="field-hint venue-room-noplan">
          <Signpost size={14} aria-hidden /> {emptyHint}
        </span>
        <button
          type="button"
          className="btn-sm venue-room-plan-btn"
          onClick={() => {
            onChange(stored ?? newPack());
            onOpen(true);
          }}
        >
          Set up a sign pack
        </button>
      </div>
    );
  }
  const total = pack.slots.reduce((n, s) => n + s.count, 0);
  const sizes = [...new Set(pack.slots.map((s) => s.paperSize))].join(", ");
  const to = roomName != null ? pack.subVenueLabel || roomName || "this room" : pack.subVenueLabel || pack.venueLabel;
  const unchanged = json(pack) === json(stored);
  return (
    <div className="venue-room-pack-wrap">
      <div className="venue-room-pack">
        <span className="room-card-text">
          <strong>Sign pack</strong>
          <span className="field-hint">
            {total} sign{total === 1 ? "" : "s"} ({sizes}){to ? ` to “${to}”` : ""}
          </span>
        </span>
        <span className="row venue-room-plan-btn" style={{ gap: 6 }}>
          {canEdit ? mover : null}
          {stored && unchanged ? (
            <Link className="btn btn-sm" href={printHref}>
              <Printer size={14} aria-hidden /> Print
            </Link>
          ) : null}
          <button type="button" className="btn-sm" aria-expanded={open} onClick={() => onOpen(!open)}>
            {open ? (canEdit ? "Done" : "Close") : canEdit ? "Edit" : "Show"}
          </button>
        </span>
      </div>
      {open ? (
        <div className="stack venue-room-pack-body">
          <fieldset className="fieldset-plain" disabled={!canEdit}>
            <SignPackEditor
              pack={pack}
              roomName={roomName}
              onChange={(fn) => onChange(fn(pack))}
              clientLogos={clientLogos}
              logosConfigured={logosConfigured}
              busy={busy}
            />
          </fieldset>
          {canEdit ? (
          <div className="row row--end">
            <button
              type="button"
              className="btn-ghost btn-danger btn-sm"
              onClick={() => {
                if (!stored || window.confirm(`Remove the sign pack for ${roomName || "the whole venue"}? It goes when you save.`)) onChange(null);
              }}
            >
              <Trash2 size={14} aria-hidden /> Remove sign pack
            </button>
          </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** What merging a venue in as a room will do, in a sentence or two. */
function RoomMergeSummary({ source, target, room }: { source: Venue; target: Venue; room: VenueRoom | null }) {
  const into = room ? `${target.name}'s room “${room.name}”` : `a new room “${source.name}” in ${target.name}`;
  const only = source.rooms.length === 1 ? source.rooms[0] : null;
  // Mirrors mergeVenueAsRoom: the single room folds in unless both would bring a floor plan or a sign pack.
  const planClash = Boolean(only?.floorplan && room?.floorplan);
  const packClash = Boolean(only?.signage && (source.signage || room?.signage));
  const folds = only && !planClash && !packClash;
  const what = ["notes", "extra details"];
  const contact = [source.address && "address", source.phone && "phone", source.email && "email"].filter(Boolean) as string[];
  return (
    <div className="stack stack--sm">
      <p style={{ margin: 0 }}>
        {source.name}&apos;s {[...what, ...contact, ...(source.signage ? ["sign pack"] : [])].join(", ").replace(/, ([^,]*)$/, " and $1")} go
        into {into}, then {source.name} is deleted.
        {source.signage ? ` The pack's signs print ${target.name} as the venue and the room's name as the room line.` : ""}
      </p>
      {folds ? (
        <p className="field-hint" style={{ margin: 0 }}>
          Its room “{only!.name}”{only!.floorplan ? " and its floor plan" : ""} {only!.floorplan || only!.signage ? "are" : "is"} folded into the
          same room.
        </p>
      ) : source.rooms.length ? (
        <p className="field-hint" style={{ margin: 0 }}>
          {source.rooms.length === 1 ? "Its room joins" : `Its ${source.rooms.length} rooms join`} {target.name} as{" "}
          {source.rooms.length === 1 ? "a room" : "rooms"} of their own, named “{source.name} – …”
          {only ? ` (both would bring a ${planClash ? "floor plan" : "sign pack"})` : ""}.
        </p>
      ) : null}
      {source.logoKey && source.logoKey !== target.logoKey ? (
        <p className="field-hint" style={{ margin: 0 }}>
          {source.name}&apos;s logo isn&apos;t kept: rooms use {target.name}&apos;s.
        </p>
      ) : null}
    </div>
  );
}

/** What merging will bring across, in a sentence or two. */
function MergeSummary({ source, target }: { source: Venue; target: Venue }) {
  const plans = source.rooms.filter((r) => r.floorplan).length;
  const packs = source.rooms.filter((r) => r.signage).length;
  const clashes = source.rooms.filter((r) => target.rooms.some((t) => t.name.trim().toLowerCase() === r.name.trim().toLowerCase()));
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? "" : "s"}`;
  const parts = [n(source.rooms.length, "room"), plans ? n(plans, "floor plan") : "", packs ? n(packs, "room sign pack") : ""].filter(Boolean);
  return (
    <div className="stack stack--sm">
      <p style={{ margin: 0 }}>
        {source.rooms.length ? `Moves ${parts.join(", ").replace(/, ([^,]*)$/, " and $1")} into ${target.name}` : `Merges ${source.name} into ${target.name}`}, then deletes {source.name}. Details{" "}
        {target.name} doesn&apos;t have yet (address, phone, email, logo) are filled in from {source.name}; notes and extra details
        are added to its own. Plans made from {source.name}&apos;s rooms still offer their updates.
      </p>
      {clashes.length ? (
        <p className="field-hint" style={{ margin: 0 }}>
          Both venues have {clashes.map((r) => `“${r.name}”`).join(", ")}. Both are kept, with “({source.name})” after the name of
          the one coming in, so you can compare them and remove one.
        </p>
      ) : null}
    </div>
  );
}
