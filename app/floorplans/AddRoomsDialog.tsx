"use client";

import { Building2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Field, Modal, Segmented, Tabs } from "@/app/components/ui";
import { RoomThumb, templateSizeText } from "@/app/floorplans/RoomThumb";
import { roomLocalBounds } from "@/lib/floorplans/room";
import { ROOM_TEMPLATE_UNITS_PER_METRE } from "@/lib/floorplans/roomTemplates";
import type { RoomPick } from "@/lib/floorplans/venueMap";
import type { FloorplanCanvasObject, FloorplanRoomTemplate, FloorplanVenue } from "@/types";

type Mode = "plan" | "context" | "off";

const UPM = ROOM_TEMPLATE_UNITS_PER_METRE;
const MODE_OPTIONS = [
  { value: "plan" as const, label: "Plan", title: "Part of the plan: counted in areas and exits" },
  { value: "context" as const, label: "Context", title: "Drawn faded, for orientation; not counted" },
  { value: "off" as const, label: "–", title: "Leave out" }
];
const NEXT: Record<Mode, Mode> = { off: "plan", plan: "context", context: "off" };

/** A room's outline on the map, in template units. */
function outline(t: FloorplanRoomTemplate): string {
  const ox = t.mapPosition!.x * UPM;
  const oy = t.mapPosition!.y * UPM;
  return `M ${t.room.points.map((p) => `${ox + p.x} ${oy + p.y}`).join(" L ")} Z`;
}

/**
 * Pick rooms from a venue to bring into a plan: on the venue's map, a floor at a time, so rooms that
 * adjoin come in lined up; rooms not on the map come in beside them. Each room is part of the plan or
 * context.
 */
export function AddRoomsDialog({
  venues,
  objects,
  initialVenueId,
  onAdd,
  onClose,
  onOpenVenues
}: {
  venues: FloorplanVenue[];
  /** What's on the plan now, to mark rooms already there. */
  objects: FloorplanCanvasObject[];
  initialVenueId?: string;
  onAdd: (venue: FloorplanVenue, picks: RoomPick[]) => void;
  onClose: () => void;
  onOpenVenues: () => void;
}) {
  const firstVenue = venues.find((v) => v.id === initialVenueId) ?? venues.find((v) => v.rooms.length) ?? venues[0];
  const [venueId, setVenueId] = useState(firstVenue?.id ?? "");
  const venue = venues.find((v) => v.id === venueId);
  const floorsWithRooms = useMemo(
    () => (venue?.floors ?? []).filter((f) => venue?.rooms.some((r) => r.mapPosition?.floorId === f.id)),
    [venue]
  );
  const [floorId, setFloorId] = useState(floorsWithRooms[0]?.id ?? "");
  const floor = floorsWithRooms.find((f) => f.id === floorId) ?? floorsWithRooms[0] ?? null;
  const [modes, setModes] = useState<Record<string, Mode>>({});

  const onPlan = useMemo(() => {
    const ids = new Set<string>();
    // By room id alone: a room added before its venue was merged into this one still counts as on the plan.
    for (const o of objects) if (o.type === "room" && o.source) ids.add(o.source.templateId);
    return ids;
  }, [objects]);

  const mapped = venue && floor ? venue.rooms.filter((r) => r.mapPosition?.floorId === floor.id) : [];
  const unmapped = venue ? venue.rooms.filter((r) => !r.mapPosition) : [];
  const modeOf = (id: string): Mode => modes[id] ?? "off";
  const setMode = (id: string, mode: Mode) => setModes((m) => ({ ...m, [id]: mode }));
  // Only this floor's rooms and the unmapped ones count: switching floors starts a fresh pick.
  const picks: RoomPick[] = [...mapped, ...unmapped]
    .filter((r) => modeOf(r.id) !== "off" && !onPlan.has(r.id))
    .map((template) => ({ template, context: modeOf(template.id) === "context" }));
  const planCount = picks.filter((p) => !p.context).length;

  function switchVenue(id: string) {
    setVenueId(id);
    setModes({});
    const v = venues.find((x) => x.id === id);
    setFloorId((v?.floors ?? []).find((f) => v?.rooms.some((r) => r.mapPosition?.floorId === f.id))?.id ?? "");
  }

  function switchFloor(id: string) {
    setFloorId(id);
    setModes({});
  }

  const map = (() => {
    if (!mapped.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const t of mapped) {
      const b = roomLocalBounds(t.room);
      minX = Math.min(minX, t.mapPosition!.x * UPM + b.minX);
      minY = Math.min(minY, t.mapPosition!.y * UPM + b.minY);
      maxX = Math.max(maxX, t.mapPosition!.x * UPM + b.maxX);
      maxY = Math.max(maxY, t.mapPosition!.y * UPM + b.maxY);
    }
    const pad = Math.max(maxX - minX, maxY - minY) * 0.04;
    const font = Math.max(maxX - minX, maxY - minY) / 42;
    return (
      <svg
        className="add-rooms-map"
        viewBox={`${minX - pad} ${minY - pad} ${maxX - minX + pad * 2} ${maxY - minY + pad * 2}`}
        role="group"
        aria-label={`${floor?.name ?? "Floor"} map: click a room to add it`}
      >
        {mapped.map((t) => {
          const mode = onPlan.has(t.id) ? "already" : modeOf(t.id);
          const b = roomLocalBounds(t.room);
          const cx = t.mapPosition!.x * UPM + (b.minX + b.maxX) / 2;
          const cy = t.mapPosition!.y * UPM + (b.minY + b.maxY) / 2;
          return (
            <g
              key={t.id}
              className={`add-rooms-room add-rooms-room--${mode}`}
              role="button"
              tabIndex={mode === "already" ? -1 : 0}
              aria-label={`${t.name}: ${mode === "already" ? "on the plan" : mode === "off" ? "not added" : mode}`}
              onClick={() => mode !== "already" && setMode(t.id, NEXT[mode])}
              onKeyDown={(e) => {
                if (mode !== "already" && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  setMode(t.id, NEXT[mode]);
                }
              }}
            >
              <path d={outline(t)} strokeWidth={font / 6} />
              <text x={cx} y={cy} fontSize={font} textAnchor="middle" dominantBaseline="middle">
                {t.name}
              </text>
              {mode !== "off" ? (
                <text x={cx} y={cy + font * 1.3} fontSize={font * 0.8} textAnchor="middle" dominantBaseline="middle" className="add-rooms-tag">
                  {mode === "already" ? "On the plan" : mode === "plan" ? "Plan" : "Context"}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    );
  })();

  const row = (t: FloorplanRoomTemplate) => (
    <li key={t.id} className="add-rooms-row">
      <RoomThumb room={t.room} fixtures={t.fixtures} size={40} />
      <span className="add-rooms-name">
        <strong>{t.name}</strong>
        <span className="field-hint">{templateSizeText(t)}</span>
      </span>
      {onPlan.has(t.id) ? (
        <span className="field-hint">On the plan</span>
      ) : (
        <Segmented size="sm" value={modeOf(t.id)} options={MODE_OPTIONS} onChange={(m) => setMode(t.id, m)} aria-label={`Add ${t.name} as`} />
      )}
    </li>
  );

  return (
    <Modal
      title="Add rooms"
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onOpenVenues}>
            <Building2 size={15} aria-hidden /> Venues
          </button>
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" disabled={!venue || !picks.length} onClick={() => venue && onAdd(venue, picks)}>
            {picks.length
              ? `Add ${picks.length} room${picks.length === 1 ? "" : "s"}${planCount < picks.length ? ` (${picks.length - planCount} as context)` : ""}`
              : "Add rooms"}
          </button>
        </>
      }
    >
      {venues.length === 0 ? (
        <p className="field-hint" style={{ margin: 0 }}>
          No rooms saved yet. Set them up in Venues, or select a room on a plan and use Save as room template.
        </p>
      ) : (
        <div className="stack">
          <Field label="Venue">
            <select value={venueId} onChange={(e) => switchVenue(e.target.value)}>
              {venues.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.rooms.length} room{v.rooms.length === 1 ? "" : "s"})
                </option>
              ))}
            </select>
          </Field>
          {floorsWithRooms.length > 1 ? (
            <Tabs value={floor?.id ?? ""} tabs={floorsWithRooms.map((f) => ({ value: f.id, label: f.name }))} onChange={switchFloor} aria-label="Floors" />
          ) : null}
          {map ? (
            <>
              <div className="add-rooms-map-wrap">{map}</div>
              <p className="field-hint" style={{ margin: 0 }}>
                Click a room to cycle it through Plan, Context and off. Rooms from {floor?.name ?? "this floor"} come in lined up as they
                are on the map{objects.some((o) => o.type === "room" && o.group) ? ", next to the plan's rooms from the same floor" : ""}.
              </p>
              <ul className="add-rooms-list" aria-label={`Rooms on ${floor?.name ?? "this floor"}`}>
                {mapped.map(row)}
              </ul>
            </>
          ) : null}
          {unmapped.length ? (
            <>
              {map ? <h3 className="add-rooms-sub">Not on the venue map</h3> : null}
              <ul className="add-rooms-list" aria-label="Rooms not on the venue map">
                {unmapped.map(row)}
              </ul>
              {map ? (
                <p className="field-hint" style={{ margin: 0 }}>
                  These come in beside the others; line them up yourself, or put them on the venue map first.
                </p>
              ) : null}
            </>
          ) : null}
          {venue && !venue.rooms.length ? (
            <p className="field-hint" style={{ margin: 0 }}>
              {venue.name} has no rooms with a floor plan yet.
            </p>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
