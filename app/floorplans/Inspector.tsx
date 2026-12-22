"use client";

import { BookmarkPlus, BringToFront, SendToBack, SplitSquareHorizontal, Trash2, Unlink } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Disclosure, Field, Section, Segmented, Switch } from "@/app/components/ui";
import { NumericInput } from "@/app/floorplans/NumericInput";
import {
  DEFAULT_FILLS,
  DEFAULT_UNITS_PER_METRE,
  ROUND_TABLE_SIZES,
  roundTableRadius,
  type RoundTableSize,
  chairMetrics,
  seatOffsets,
  FILL_SWATCHES,
  MAX_TABLE_SEATS,
  recommendedRectSize,
  resizeRect,
  roundRadiusForSeats,
  tableSeatCount,
  tableShape
} from "@/lib/floorplans/geometry";
import { guestCountFor, tableKey, type TableGuestMap } from "@/lib/floorplans/guests";
import { isStage } from "@/lib/floorplans/theatre";
import {
  DEFAULT_CHAIRS,
  chairOptionLabel,
  CHEVRON_DEFAULT_ANGLE,
  CHEVRON_MAX_ANGLE,
  MAX_SEATING_ROWS,
  ROW_SHAPES,
  MAX_SEATS_PER_ROW,
  blockAisleWidth,
  chairPreset,
  evenAisles,
  keepFrontRow,
  longestRun,
  pruneRemoved,
  seatGap,
  rowShape,
  seatingAisles,
  seatingCurveRadius,
  seatingMinCurveRadius,
  seatingRowLengths,
  seatingSeatCount,
  seatingWheelchairCount,
  seatingSize,
  seatway,
  type ChairType
} from "@/lib/floorplans/seating";
import {
  cleanCorners,
  insertCorner,
  normaliseRoom,
  polygonArea,
  polygonPerimeter,
  removeCorner,
  setWallLength,
  wallLengths
} from "@/lib/floorplans/room";
import {
  OPENING_KINDS,
  clampOffset,
  isDoor,
  newOpening,
  openingKindLabel,
  openingNeighbours,
  remapOpenings,
  type OpeningSide
} from "@/lib/floorplans/openings";
import type {
  FloorplanCanvasObject,
  FloorplanOpening,
  FloorplanOpeningKind,
  FloorplanRoomObject,
  FloorplanSeatingObject,
  FloorplanTableObject
} from "@/types";

interface Props {
  /** The object being edited (last one selected). */
  primary: FloorplanCanvasObject;
  selectionCount: number;
  tableGuests: TableGuestMap | null;
  /** Guests seated at tables on the plan; used for room area per guest. */
  totalGuests: number;
  gridSize: number;
  unitsPerMetre: number | null;
  /** Applies a change to every selected object of the primary's type. `key` coalesces rapid edits into one undo step. */
  onPatch: (patch: (obj: FloorplanCanvasObject) => FloorplanCanvasObject, key?: string) => void;
  onDelete: () => void;
  onOrder: (where: "front" | "back") => void;
  /** Seat editing for a single seating block: null when not editing. */
  seatEdit?: { id: string; tool: "remove" | "wheelchair" } | null;
  onSeatEdit?: (tool: "remove" | "wheelchair" | null) => void;
  /** Fill the selected rectangle with theatre seating. */
  onFillShape?: () => void;
  /** Take out the chairs that stand on a pillar, bar or other object. */
  onClearUnderObjects?: () => void;
  /** The door or window being edited in the selected room. */
  openingId?: string | null;
  onOpeningId?: (id: string | null) => void;
  /** Where the selected room came from ("Hartwell House › The Orangery, version 3"), and saving it as a template. */
  roomTemplate?: { source: string | null; onSave?: () => void };
  /** The selected room's group (rooms lined up from a venue map): the other rooms' names, locking and detaching. */
  roomGroup?: { names: string[]; locked: boolean; onLock: (locked: boolean) => void; onDetach: () => void };
  /** Doors: the rooms they can lead to, and the room each opens into on this plan (by opening id). */
  doorways?: Doorways;
  /** Chair types for seating blocks (Settings › Chair types). */
  chairs?: ChairType[];
}

/** "Room 2", "Room 2 and the Atrium", "Room 2, Room 3 and the Atrium". */
function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function Swatches({
  value,
  onChange,
  allowNone,
  defaultHex
}: {
  value: string | undefined;
  onChange: (hex: string | undefined) => void;
  allowNone?: boolean;
  defaultHex: string;
}) {
  return (
    <div className="swatches" role="radiogroup" aria-label="Fill colour">
      <button
        type="button"
        role="radio"
        aria-checked={value === undefined}
        className={`swatch${value === undefined ? " swatch--active" : ""}`}
        style={{ background: defaultHex }}
        title="Default"
        aria-label="Default colour"
        onClick={() => onChange(undefined)}
      />
      {FILL_SWATCHES.map((s) => (
        <button
          key={s.hex}
          type="button"
          role="radio"
          aria-checked={value === s.hex}
          className={`swatch${value === s.hex ? " swatch--active" : ""}`}
          style={{ background: s.hex }}
          title={s.name}
          aria-label={s.name}
          onClick={() => onChange(s.hex)}
        />
      ))}
      {allowNone ? (
        <button
          type="button"
          role="radio"
          aria-checked={value === "none"}
          className={`swatch swatch--none${value === "none" ? " swatch--active" : ""}`}
          title="No fill (outline only)"
          aria-label="No fill"
          onClick={() => onChange("none")}
        />
      ) : null}
    </div>
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  step,
  hint,
  commitOnBlur,
  onChange
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  hint?: ReactNode;
  commitOnBlur?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <NumericInput
        min={min}
        max={max}
        step={step}
        decimals={1}
        commitOnBlur={commitOnBlur}
        value={Number.isFinite(value) ? value : null}
        onCommit={(n) => {
          if (n != null) onChange(n);
        }}
      />
    </Field>
  );
}

/**
 * A length stored in canvas units. With a scale set it is shown and edited in metres; `factor` 2 turns a
 * stored radius into a diameter.
 */
function LengthField({
  label,
  units,
  upm,
  min = 6,
  factor = 1,
  hint,
  onChange
}: {
  label: string;
  units: number;
  upm: number | null;
  min?: number;
  factor?: 1 | 2;
  hint?: ReactNode;
  onChange: (units: number) => void;
}) {
  if (!upm) {
    return (
      <NumberField
        label={factor === 2 ? label.replace(/\(m\)$/, "").replace("Diameter", "Radius") : label.replace(/ \(m\)$/, "")}
        min={min}
        value={units}
        hint={hint}
        onChange={(v) => onChange(Math.max(min, v))}
      />
    );
  }
  const shown = (units * factor) / upm;
  return (
    <Field label={label} hint={hint}>
      <NumericInput
        min={Math.ceil(((min * factor) / upm) * 100) / 100}
        step={0.1}
        value={shown}
        onCommit={(m) => {
          if (m != null && m > 0) onChange(Math.max(min, (m * upm) / factor));
        }}
      />
    </Field>
  );
}

/** Table number: the field can be emptied while retyping; an empty value is never saved. */
function TableNumberInput({
  value,
  disabled,
  onChange
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(value);
  }, [value]);
  return (
    <input
      value={text}
      disabled={disabled}
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(e) => {
        setText(e.target.value);
        if (e.target.value.trim()) onChange(e.target.value);
      }}
      onBlur={() => {
        focused.current = false;
        if (!text.trim()) setText(value);
      }}
    />
  );
}

function titleFor(obj: FloorplanCanvasObject, count: number): string {
  if (count > 1) return `${count} selected`;
  if (obj.type === "table") return `Table ${obj.tableNumber}`;
  if (obj.type === "rect") return obj.label || "Rectangle";
  if (obj.type === "circle") return obj.label || "Circle";
  if (obj.type === "seating") return obj.name?.trim() || "Seating block";
  if (obj.type === "room") return obj.name?.trim() || "Room";
  return "Text";
}

export function Inspector({
  primary,
  selectionCount,
  tableGuests,
  totalGuests,
  gridSize,
  unitsPerMetre,
  onPatch,
  onDelete,
  onOrder,
  seatEdit,
  onSeatEdit,
  onClearUnderObjects,
  onFillShape,
  openingId,
  onOpeningId,
  roomTemplate,
  roomGroup,
  doorways,
  chairs = DEFAULT_CHAIRS
}: Props) {
  const patchTable = (fn: (t: FloorplanTableObject) => FloorplanTableObject, key?: string) =>
    onPatch((o) => (o.type === "table" ? fn(o) : o), key);

  return (
    <Section
      title={titleFor(primary, selectionCount)}
      actions={
        <>
          <button type="button" className="icon-btn icon-btn--sm" title="Bring to front" aria-label="Bring to front" onClick={() => onOrder("front")}>
            <BringToFront size={15} />
          </button>
          <button type="button" className="icon-btn icon-btn--sm" title="Send to back" aria-label="Send to back" onClick={() => onOrder("back")}>
            <SendToBack size={15} />
          </button>
          <button type="button" className="icon-btn icon-btn--sm btn-danger" title="Delete" aria-label="Delete selection" onClick={onDelete}>
            <Trash2 size={15} />
          </button>
        </>
      }
    >
      <div className="stack">
        {primary.type === "table" ? (
          <TableFields
            table={primary}
            tableGuests={tableGuests}
            patchTable={patchTable}
            multiple={selectionCount > 1}
            unitsPerMetre={unitsPerMetre}
          />
        ) : null}

        {primary.type === "seating" ? (
          <SeatingFields
            block={primary}
            multiple={selectionCount > 1}
            unitsPerMetre={unitsPerMetre}
            chairs={chairs}
            patchSeating={(fn, key) => onPatch((o) => (o.type === "seating" ? fn(o) : o), key)}
            seatTool={seatEdit?.id === primary.id ? seatEdit.tool : null}
            onSeatTool={onSeatEdit}
            onClearUnderObjects={onClearUnderObjects}
          />
        ) : null}

        {primary.type === "room" ? (
          <RoomFields
            room={primary}
            unitsPerMetre={unitsPerMetre}
            totalGuests={tableGuests ? totalGuests : 0}
            patchRoom={(fn, key) => onPatch((o) => (o.type === "room" ? fn(o) : o), key)}
            onFill={selectionCount === 1 ? onFillShape : undefined}
            openingId={selectionCount === 1 ? (openingId ?? null) : null}
            onOpeningId={onOpeningId}
            roomTemplate={selectionCount === 1 ? roomTemplate : undefined}
            roomGroup={selectionCount === 1 ? roomGroup : undefined}
            doorways={selectionCount === 1 ? doorways : undefined}
            multiple={selectionCount > 1}
          />
        ) : null}

        {primary.type === "rect" ? (
          <>
            <div className="form-grid">
              <Field label="Label" className="span-all">
                <input
                  value={primary.label ?? ""}
                  placeholder="e.g. Stage"
                  onChange={(e) =>
                    onPatch((o) => (o.type === "rect" ? { ...o, label: e.target.value || undefined } : o), "label")
                  }
                />
              </Field>
              <LengthField
                label="Width (m)"
                units={primary.width}
                upm={unitsPerMetre}
                onChange={(v) => onPatch((o) => (o.type === "rect" ? resizeRect(o, v, o.height) : o), "width")}
              />
              <LengthField
                label="Depth (m)"
                units={primary.height}
                upm={unitsPerMetre}
                onChange={(v) => onPatch((o) => (o.type === "rect" ? resizeRect(o, o.width, v) : o), "height")}
              />
              <RotationField
                value={primary.rotation ?? 0}
                onChange={(v) => onPatch((o) => (o.type === "rect" ? { ...o, rotation: v || undefined } : o), "rotation")}
              />
            </div>
            {unitsPerMetre ? (
              <p className="field-hint" style={{ margin: 0 }}>
                Area {((primary.width * primary.height) / (unitsPerMetre * unitsPerMetre)).toFixed(1)} m²
                {tableGuests && totalGuests > 0
                  ? ` · ${((primary.width * primary.height) / (unitsPerMetre * unitsPerMetre) / totalGuests).toFixed(2)} m² per guest`
                  : ""}
              </p>
            ) : null}
            <Field label="Fill" as="div">
              <Swatches
                value={primary.fill}
                allowNone
                defaultHex={DEFAULT_FILLS.rect}
                onChange={(fill) => onPatch((o) => (o.type === "rect" ? { ...o, fill } : o))}
              />
            </Field>
            {onFillShape && selectionCount === 1 ? (
              <button type="button" className="btn-sm" onClick={onFillShape}>
                Fill with seating or tables…
              </button>
            ) : null}
            <Switch
              label="Keep clear"
              hint="Drawn hatched. Tables, seating and Fill an area stay off it, e.g. a fire point or service route."
              checked={Boolean(primary.keepClear)}
              onChange={(keepClear) =>
                onPatch((o) =>
                  o.type === "rect" ? { ...o, keepClear: keepClear || undefined, fill: keepClear ? "none" : o.fill === "none" ? undefined : o.fill } : o
                )
              }
            />
            <Switch
              label="Stage"
              hint="Auto layout and Fill an area set the seating out in front of it, and the checks measure the front row from it."
              checked={isStage(primary)}
              onChange={(stage) => onPatch((o) => (o.type === "rect" ? { ...o, stage } : o))}
            />
            <Switch
              label="Exit"
              hint="Counts towards total exit width (its longer side) in the plan measurements."
              checked={Boolean(primary.exit)}
              onChange={(exit) => onPatch((o) => (o.type === "rect" ? { ...o, exit: exit || undefined } : o))}
            />
          </>
        ) : null}

        {primary.type === "circle" ? (
          <>
            <div className="form-grid">
              <Field label="Label" className="span-all">
                <input
                  value={primary.label ?? ""}
                  onChange={(e) =>
                    onPatch((o) => (o.type === "circle" ? { ...o, label: e.target.value || undefined } : o), "label")
                  }
                />
              </Field>
              <LengthField
                label="Diameter (m)"
                factor={2}
                min={4}
                units={primary.radius}
                upm={unitsPerMetre}
                onChange={(v) => onPatch((o) => (o.type === "circle" ? { ...o, radius: v } : o), "radius")}
              />
            </div>
            <Field label="Fill" as="div">
              <Swatches
                value={primary.fill}
                allowNone
                defaultHex={DEFAULT_FILLS.circle}
                onChange={(fill) => onPatch((o) => (o.type === "circle" ? { ...o, fill } : o))}
              />
            </Field>
          </>
        ) : null}

        {primary.type === "text" ? (
          <>
            <Field label="Text">
              <textarea
                rows={2}
                value={primary.text}
                onChange={(e) => onPatch((o) => (o.type === "text" ? { ...o, text: e.target.value } : o), "text")}
              />
            </Field>
            <div className="form-grid">
              <NumberField
                label="Font size"
                min={6}
                max={200}
                value={primary.fontSize}
                onChange={(v) => onPatch((o) => (o.type === "text" ? { ...o, fontSize: Math.max(6, Math.min(200, v)) } : o), "font")}
              />
              <RotationField
                value={primary.rotation ?? 0}
                onChange={(v) => onPatch((o) => (o.type === "text" ? { ...o, rotation: v || undefined } : o), "rotation")}
              />
            </div>
            <Switch
              label="Bold"
              checked={Boolean(primary.bold)}
              onChange={(bold) => onPatch((o) => (o.type === "text" ? { ...o, bold: bold || undefined } : o))}
            />
          </>
        ) : null}

        {selectionCount > 1 ? (
          <p className="field-hint" style={{ margin: 0 }}>
            Changes apply to every selected{" "}
            {primary.type === "table"
              ? "table"
              : primary.type === "text"
                ? "label"
                : primary.type === "seating"
                  ? "seating block"
                  : primary.type === "room"
                    ? "room"
                    : "shape"}{" "}
            of the
            same kind. Grid snap is{" "}
            {unitsPerMetre ? `${Number((gridSize / unitsPerMetre).toFixed(2))} m` : `${gridSize} units`}.
          </p>
        ) : null}
      </div>
    </Section>
  );
}

function RotationField({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <NumberField
      label="Rotation °"
      min={-360}
      max={360}
      step={15}
      value={value}
      onChange={(v) => onChange(((Math.round(v) % 360) + 360) % 360)}
    />
  );
}

function TableFields({
  table,
  tableGuests,
  patchTable,
  multiple,
  unitsPerMetre
}: {
  table: FloorplanTableObject;
  tableGuests: TableGuestMap | null;
  patchTable: (fn: (t: FloorplanTableObject) => FloorplanTableObject, key?: string) => void;
  multiple: boolean;
  unitsPerMetre: number | null;
}) {
  const shape = tableShape(table);
  const seats = tableSeatCount(table);
  const guestCount = guestCountFor(table.tableNumber, tableGuests);
  const names = tableGuests ? (tableGuests[tableKey(table.tableNumber)]?.guests ?? []) : [];

  // Seat count never resizes the table; a hint below says when the chairs no longer fit.
  const rectSize = (n: number, oneSide: boolean) => {
    const size = recommendedRectSize(n, oneSide);
    const k = (unitsPerMetre ?? DEFAULT_UNITS_PER_METRE) / DEFAULT_UNITS_PER_METRE;
    return { width: size.width * k, height: size.height * k };
  };
  // Same rule everywhere: the smallest standard round for the seat count (5 ft to 10, 6 ft to 12, then larger).
  const roundRadius = (n: number) => roundRadiusForSeats(n, unitsPerMetre ?? DEFAULT_UNITS_PER_METRE);

  const setSeats = (n: number) =>
    patchTable((t) => ({ ...t, seats: Math.max(0, Math.min(60, Math.round(n))) }), "seats");

  const crowded = (() => {
    // Round chairs scale with the table, so judge rounds by standard spacing rather than by chairs touching.
    if (shape === "round") return seats > 0 && table.radius < roundRadius(seats) - 0.05;
    const offsets = seatOffsets(table);
    if (offsets.length < 2) return false;
    const { radius } = chairMetrics(table);
    for (let i = 0; i < offsets.length; i += 1) {
      for (let j = i + 1; j < offsets.length; j += 1) {
        if (Math.hypot(offsets[i].x - offsets[j].x, offsets[i].y - offsets[j].y) < radius * 2 - 0.01) return true;
      }
    }
    return false;
  })();

  const setShape = (value: "round" | "rect") =>
    patchTable((t) => {
      if (tableShape(t) === value) return t;
      const n = tableSeatCount(t);
      if (value === "rect") {
        const size = rectSize(n, Boolean(t.seatsOneSide));
        return { ...t, shape: "rect", width: size.width, height: size.height, radius: size.height / 2, seatSpan: undefined };
      }
      return { ...t, shape: undefined, width: undefined, height: undefined, seatsOneSide: undefined, radius: roundRadius(n) };
    });

  return (
    <>
      <div className="form-grid">
        <Field label="Table number">
          <TableNumberInput
            key={table.id}
            value={table.tableNumber}
            disabled={multiple}
            onChange={(tableNumber) => patchTable((t) => ({ ...t, tableNumber }), "number")}
          />
        </Field>
        <NumberField label="Seats" min={0} max={MAX_TABLE_SEATS} step={1} value={seats} onChange={setSeats} />
        <Field label="Label" className="span-all" hint="Printed instead of “Table N”, e.g. Top table.">
          <input
            value={table.label ?? ""}
            onChange={(e) => patchTable((t) => ({ ...t, label: e.target.value || undefined }), "label")}
          />
        </Field>
      </div>

      {crowded ? (
        <div className="stack stack--sm">
          <p className="field-hint" style={{ margin: 0 }}>
            {shape === "round" ? "More seats than this size takes at standard spacing." : "Chairs overlap at this size."}
          </p>
          <button
            type="button"
            className="btn-sm"
            onClick={() =>
              patchTable((t) => {
                const n = tableSeatCount(t);
                if (tableShape(t) === "round") return { ...t, radius: Math.max(t.radius, roundRadius(n)) };
                return { ...t, width: Math.max(t.width ?? 0, rectSize(n, Boolean(t.seatsOneSide)).width) };
              })
            }
          >
            Enlarge table to fit
          </button>
        </div>
      ) : null}

      <Field label="Shape" as="div">
        <Segmented
          value={shape}
          options={[
            { value: "round", label: "Round" },
            { value: "rect", label: "Rectangular" }
          ]}
          onChange={setShape}
        />
      </Field>

      {shape === "round" ? (
        <div className="form-grid">
          <Field label="Standard size" as="div" className="span-all">
            <div style={{ display: "flex", gap: 6 }}>
              {(Object.keys(ROUND_TABLE_SIZES) as RoundTableSize[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  className="btn-sm"
                  title={`${ROUND_TABLE_SIZES[key].label} round, ${ROUND_TABLE_SIZES[key].seats} chairs`}
                  onClick={() =>
                    patchTable((t) => ({
                      ...t,
                      radius: roundTableRadius(key, unitsPerMetre ?? DEFAULT_UNITS_PER_METRE),
                      seats: ROUND_TABLE_SIZES[key].seats
                    }))
                  }
                >
                  {ROUND_TABLE_SIZES[key].label} · {ROUND_TABLE_SIZES[key].seats}
                </button>
              ))}
            </div>
          </Field>
          <LengthField
            label="Diameter (m)"
            factor={2}
            units={table.radius}
            upm={unitsPerMetre}
            onChange={(v) => patchTable((t) => ({ ...t, radius: Math.min(400, v) }), "radius")}
          />
          <NumberField
            label="Seat arc °"
            min={30}
            max={360}
            step={10}
            value={table.seatSpan ?? 360}
            hint="360 = all round; less for cabaret."
            onChange={(v) =>
              patchTable((t) => ({ ...t, seatSpan: v >= 360 ? undefined : Math.max(30, Math.round(v)) }), "arc")
            }
          />
          {(table.seatSpan ?? 360) < 360 ? (
            <RotationField value={table.rotation ?? 0} onChange={(v) => patchTable((t) => ({ ...t, rotation: v || undefined }), "rotation")} />
          ) : null}
        </div>
      ) : (
        <>
          <div className="form-grid">
            <LengthField
              label="Length (m)"
              units={table.width ?? table.radius * 3}
              upm={unitsPerMetre}
              onChange={(v) => patchTable((t) => ({ ...t, width: v }), "width")}
            />
            <LengthField
              label="Depth (m)"
              units={table.height ?? table.radius * 2}
              upm={unitsPerMetre}
              onChange={(v) =>
                patchTable((t) => ({ ...t, height: v, radius: Math.max(6, Math.min(t.width ?? v, v) / 2) }), "height")
              }
            />
            <RotationField value={table.rotation ?? 0} onChange={(v) => patchTable((t) => ({ ...t, rotation: v || undefined }), "rotation")} />
          </div>
          <Switch
            label="Seats on one side only"
            hint="Chairs along the front edge, e.g. a top table."
            checked={Boolean(table.seatsOneSide)}
            onChange={(on) => patchTable((t) => ({ ...t, seatsOneSide: on || undefined }))}
          />
        </>
      )}

      <Field label="Fill" as="div" hint="Overrides the occupancy colour when set.">
        <Swatches
          value={table.fill}
          defaultHex={DEFAULT_FILLS.table}
          onChange={(fill) => patchTable((t) => ({ ...t, fill }))}
        />
      </Field>

      {guestCount != null && !multiple ? (
        <div className="stack stack--sm">
          <p className="field-hint" style={{ margin: 0 }}>
            <strong>{guestCount}</strong> guest{guestCount === 1 ? "" : "s"} for {seats} seat{seats === 1 ? "" : "s"}
            {guestCount > seats ? ` — ${guestCount - seats} too many` : guestCount < seats ? ` — ${seats - guestCount} spare` : ""}
          </p>
          {guestCount > 0 && guestCount !== seats ? (
            <button type="button" className="btn-sm" onClick={() => setSeats(guestCount)}>
              Set seats to {guestCount}
            </button>
          ) : null}
          {names.length ? (
            <ul className="field-hint" style={{ margin: 0, paddingLeft: 16, maxHeight: 140, overflow: "auto" }}>
              {names.map((g, i) => (
                <li key={`${g.name}-${i}`}>
                  {g.name}
                  {g.dietary ? ` — ${g.dietary}` : ""}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function AislePositions({
  value,
  seats,
  disabled,
  onChange
}: {
  value: number[];
  seats: number;
  disabled: boolean;
  onChange: (aisles: number[]) => void;
}) {
  const shown = value.join(", ");
  const [text, setText] = useState(shown);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(shown);
  }, [shown]);
  const parse = (raw: string) =>
    Array.from(
      new Set(
        raw
          .split(/[\s,;]+/)
          .map((part) => Math.round(Number(part)))
          .filter((n) => Number.isFinite(n) && n >= 1 && n < seats)
      )
    ).sort((a, b) => a - b);
  return (
    <input
      value={text}
      disabled={disabled}
      inputMode="numeric"
      placeholder="e.g. 6, 14"
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parse(e.target.value));
      }}
      onBlur={() => {
        focused.current = false;
        setText(shown);
      }}
    />
  );
}

function SeatingFields({
  block,
  multiple,
  unitsPerMetre,
  chairs,
  patchSeating,
  seatTool,
  onSeatTool,
  onClearUnderObjects
}: {
  block: FloorplanSeatingObject;
  multiple: boolean;
  unitsPerMetre: number | null;
  chairs: ChairType[];
  patchSeating: (fn: (s: FloorplanSeatingObject) => FloorplanSeatingObject, key?: string) => void;
  seatTool: "remove" | "wheelchair" | null;
  onSeatTool?: (tool: "remove" | "wheelchair" | null) => void;
  onClearUnderObjects?: () => void;
}) {
  const [rowMode, setRowMode] = useState<"seatway" | "pitch">("seatway");
  const upm = unitsPerMetre;
  const k = upm ?? DEFAULT_UNITS_PER_METRE;
  const aisles = seatingAisles(block);
  const count = seatingSeatCount(block);
  const wheelchair = seatingWheelchairCount(block);
  const positions = seatingRowLengths(block);
  const removed = positions.reduce((a, b) => a + b, 0) - count - wheelchair;
  const shape = rowShape(block);
  const size = seatingSize(block);
  const metres = (units: number) => (upm ? `${(units / upm).toFixed(2)} m` : `${Math.round(units)} units`);
  // Named only while the block is still that chair type's size: a type edited in Settings since, or a
  // block resized by hand, shows as a custom size.
  const preset = chairs.find(
    (p) =>
      p.id === block.chairPreset &&
      Math.abs(p.widthM * k - block.chairWidth) < 0.01 * k &&
      Math.abs(p.depthM * k - block.chairDepth) < 0.01 * k
  );

  // Every change keeps the front row where it is; the block grows away from the stage.
  const change = (fn: (s: FloorplanSeatingObject) => FloorplanSeatingObject, key?: string) =>
    patchSeating((s) => keepFrontRow(s, pruneRemoved(fn(s))), key);

  const setChair = (id: string) =>
    change((s) => {
      const p = chairPreset(id, chairs);
      const w = p.widthM * k;
      const d = p.depthM * k;
      return {
        ...s,
        chairPreset: p.id,
        chairWidth: w,
        chairDepth: d,
        seatSpacing: w + seatGap(s),
        rowPitch: d + seatway(s)
      };
    });

  return (
    <>
      <div className="form-grid">
        <Field label="Name" className="span-all" hint="Printed behind the back row, e.g. Left, Stalls.">
          <input
            value={block.name ?? ""}
            disabled={multiple}
            onChange={(e) => patchSeating((s) => ({ ...s, name: e.target.value || undefined }), "name")}
          />
        </Field>
        <NumberField
          label="Rows"
          min={1}
          max={MAX_SEATING_ROWS}
          step={1}
          value={block.rows}
          commitOnBlur
          onChange={(v) => change((s) => ({ ...s, rows: Math.round(v) }), "rows")}
        />
        <NumberField
          label={shape === "curved" ? "Seats in front row" : "Seats per row"}
          min={1}
          max={MAX_SEATS_PER_ROW}
          step={1}
          value={block.seatsPerRow}
          commitOnBlur
          onChange={(v) =>
            change((s) => {
              const n = Math.round(v);
              return { ...s, seatsPerRow: n, aisles: (s.aisles ?? []).filter((a) => a < n) };
            }, "seats")
          }
        />
      </div>
      <p className="field-hint" style={{ margin: 0 }}>
        <strong>{count}</strong> seat{count === 1 ? "" : "s"} · {metres(size.w)} × {metres(size.h)}
        {wheelchair > 0 ? ` · ${wheelchair} wheelchair space${wheelchair === 1 ? "" : "s"}` : ""}
        {removed > 0 ? ` · ${removed} taken out` : ""}
        {shape === "curved" && positions.length > 1 ? ` · rows of ${positions[0]} to ${positions[positions.length - 1]}` : ""}
      </p>
      <Field label="Rows are" as="div">
        <Segmented
          value={shape}
          options={ROW_SHAPES}
          onChange={(next) => change((s) => ({ ...s, rowShape: next === "straight" ? undefined : next }), "rowShape")}
        />
      </Field>
      {shape === "curved" ? (
        <div className="form-grid">
          <LengthField
            label="Curve radius (m)"
            min={seatingMinCurveRadius(block)}
            units={seatingCurveRadius(block)}
            upm={upm}
            hint={`To the front row. Smaller is tighter; at least ${metres(seatingMinCurveRadius(block))}.`}
            onChange={(v) => change((s) => ({ ...s, curveRadius: Math.max(seatingMinCurveRadius(s), v) }), "curve")}
          />
        </div>
      ) : null}
      {shape === "chevron" ? (
        <div className="form-grid">
          <NumberField
            label="Wing angle (°)"
            min={0}
            max={CHEVRON_MAX_ANGLE}
            step={1}
            value={block.chevronAngle ?? CHEVRON_DEFAULT_ANGLE}
            hint="How far each side turns in towards the middle. A chevron always has a centre aisle."
            onChange={(v) => change((s) => ({ ...s, chevronAngle: Math.max(0, Math.min(CHEVRON_MAX_ANGLE, v)) }), "chevron")}
          />
        </div>
      ) : null}
      {!multiple && onSeatTool ? (
        seatTool ? (
          <div className="seat-edit stack stack--sm">
            <Field label="Clicking a chair" as="div">
              <Segmented
                value={seatTool}
                options={[
                  { value: "remove", label: "Takes it out" },
                  { value: "wheelchair", label: "Wheelchair space" }
                ]}
                onChange={(tool) => onSeatTool(tool)}
              />
            </Field>
            <p className="field-hint" style={{ margin: 0 }}>
              Click again to put a chair back. Drag across chairs to change a row at once; hold ⌥ Option for the other
              choice. Esc when done.
            </p>
            <button type="button" className="btn-sm btn-primary" onClick={() => onSeatTool(null)}>
              Done editing seats
            </button>
          </div>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <button
              type="button"
              className="btn-sm"
              title="Or double-click the block"
              onClick={() => onSeatTool("remove")}
            >
              Edit seats…
            </button>
            {onClearUnderObjects ? (
              <button
                type="button"
                className="btn-sm"
                title="Take out chairs that stand on a pillar, bar, AV desk or other object"
                onClick={onClearUnderObjects}
              >
                Clear seats under objects
              </button>
            ) : null}
          </div>
        )
      ) : null}
      {removed > 0 || wheelchair > 0 ? (
        <button
          type="button"
          className="btn-sm"
          onClick={() => patchSeating((s) => ({ ...s, removed: undefined, wheelchair: undefined }))}
        >
          Put back all chairs
        </button>
      ) : null}

      <div className="form-grid">
        <Field label="Chair" className="span-all">
          <select value={preset?.id ?? ""} onChange={(e) => e.target.value && setChair(e.target.value)}>
            {preset ? null : <option value="">Custom size</option>}
            {chairs.map((p) => (
              <option key={p.id} value={p.id}>
                {chairOptionLabel(p)}
              </option>
            ))}
          </select>
        </Field>
        <LengthField
          label="Chair width (m)"
          min={1}
          units={block.chairWidth}
          upm={upm}
          onChange={(v) =>
            change((s) => ({ ...s, chairWidth: v, seatSpacing: v + seatGap(s), chairPreset: undefined }), "chairW")
          }
        />
        <LengthField
          label="Chair depth (m)"
          min={1}
          units={block.chairDepth}
          upm={upm}
          onChange={(v) =>
            change((s) => ({ ...s, chairDepth: v, rowPitch: v + seatway(s), chairPreset: undefined }), "chairD")
          }
        />
        <LengthField
          label="Chair gap (m)"
          min={0}
          units={seatGap(block)}
          upm={upm}
          onChange={(v) => change((s) => ({ ...s, seatSpacing: s.chairWidth + v }), "gap")}
        />
      </div>

      <Field label="Row spacing" as="div">
        <Segmented
          value={rowMode}
          options={[
            { value: "seatway", label: "Seatway" },
            { value: "pitch", label: "Row pitch" }
          ]}
          onChange={setRowMode}
        />
      </Field>
      <div className="form-grid">
        {rowMode === "seatway" ? (
          <LengthField
            label="Seatway (m)"
            min={0}
            units={seatway(block)}
            upm={upm}
            hint="Clear gap from the back of one row to the front of the next."
            onChange={(v) => change((s) => ({ ...s, rowPitch: s.chairDepth + v }), "seatway")}
          />
        ) : (
          <LengthField
            label="Row pitch (m)"
            min={1}
            units={block.rowPitch}
            upm={upm}
            hint="Front of one row to the front of the next."
            onChange={(v) => change((s) => ({ ...s, rowPitch: Math.max(s.chairDepth, v) }), "pitch")}
          />
        )}
      </div>

      <div className="form-grid">
        <NumberField
          label="Aisles"
          min={shape === "chevron" ? 1 : 0}
          max={Math.max(0, block.seatsPerRow - 1)}
          step={1}
          value={aisles.length}
          onChange={(v) =>
            change((s) => ({
              ...s,
              aisles: evenAisles(s.seatsPerRow, Math.round(v)),
              aisleWidth: s.aisleWidth ?? 1.2 * k
            }), "aisles")
          }
        />
        <LengthField
          label="Aisle width (m)"
          min={0}
          units={blockAisleWidth(block)}
          upm={upm}
          onChange={(v) => change((s) => ({ ...s, aisleWidth: Math.max(seatGap(s), v) }), "aisleW")}
        />
        {aisles.length ? (
          <Field
            label="Aisle after seat"
            className="span-all"
            hint={`Seat counts from the left, looking at the stage${shape === "curved" ? ", in the front row" : ""}.`}
          >
            <AislePositions
              key={block.id}
              value={aisles}
              seats={block.seatsPerRow}
              disabled={multiple}
              onChange={(next) => change((s) => ({ ...s, aisles: next }), "aislePos")}
            />
          </Field>
        ) : null}
        <RotationField
          value={block.rotation ?? 0}
          onChange={(v) => patchSeating((s) => ({ ...s, rotation: v || undefined }), "rotation")}
        />
      </div>

      {!multiple ? (
        <p className="field-hint" style={{ margin: 0 }}>
          Longest run {longestRun(block)} seats · seatway {metres(seatway(block))}
          {aisles.length ? ` · aisles ${metres(blockAisleWidth(block))}` : ""}
        </p>
      ) : null}
    </>
  );
}

/** A room: its name, lock, area and each wall's length (editable). */
/** The clear wall either side of a door or window: to the corner, or to the next opening on the wall. */
function OpeningGaps({ room, opening, fmt }: { room: FloorplanRoomObject; opening: FloorplanOpening; fmt: (units: number) => string }) {
  const n = openingNeighbours(room, opening.id);
  if (!n) return null;
  const name = (x: FloorplanOpening) => (x.label?.trim() ? `“${x.label.trim()}”` : `the ${openingKindLabel(x.kind).toLowerCase()}`);
  const side = (s: OpeningSide, corner: string) =>
    s.gap < -0.01 ? `overlaps ${s.to ? name(s.to) : corner}` : `${fmt(Math.max(0, s.gap))} to ${s.to ? name(s.to) : corner}`;
  const wall = opening.wall + 1;
  return (
    <p className="field-hint" style={{ margin: 0 }}>
      Clear wall: {side(n.before, `the start of wall ${wall}`)} · {side(n.after, `the end of wall ${wall}`)}
    </p>
  );
}

function RoomFields({
  room,
  unitsPerMetre,
  totalGuests,
  patchRoom,
  onFill,
  openingId,
  onOpeningId,
  roomTemplate,
  roomGroup,
  doorways,
  multiple = false
}: {
  room: FloorplanRoomObject;
  unitsPerMetre: number | null;
  totalGuests: number;
  patchRoom: (fn: (r: FloorplanRoomObject) => FloorplanRoomObject, key?: string) => void;
  onFill?: () => void;
  openingId: string | null;
  onOpeningId?: (id: string | null) => void;
  roomTemplate?: { source: string | null; onSave?: () => void };
  roomGroup?: { names: string[]; locked: boolean; onLock: (locked: boolean) => void; onDetach: () => void };
  /** Doors: the rooms they can lead to, and the room each opens into on this plan (by opening id). */
  doorways?: Doorways;
  /** Several rooms selected: only what makes sense for all of them at once (a name or walls doesn't). */
  multiple?: boolean;
}) {
  if (multiple) {
    return (
      <>
        <p className="field-hint" style={{ margin: 0 }}>
          Select one room to change its name, walls, doors and windows.
        </p>
        <Switch
          label="Locked"
          hint="Locked rooms can't be moved or reshaped on the plan, so they stay put while you arrange furniture."
          checked={Boolean(room.locked)}
          onChange={(locked) => patchRoom((r) => ({ ...r, locked: locked || undefined }))}
        />
        <Switch
          label="Context rooms"
          hint="Drawn faded, for orientation: where guests arrive, where registration is. Left out of floor area and exits."
          checked={Boolean(room.context)}
          onChange={(context) => patchRoom((r) => ({ ...r, context: context || undefined }))}
        />
      </>
    );
  }
  const lengths = wallLengths(room.points);
  const upm = unitsPerMetre;
  const area = polygonArea(room.points);
  const reshape = (fn: (points: FloorplanRoomObject["points"]) => FloorplanRoomObject["points"], key?: string) =>
    patchRoom((r) => remapOpenings(r, normaliseRoom({ ...r, points: fn(r.points) })), key);
  return (
    <>
      <Field label="Name">
        <input
          value={room.name ?? ""}
          placeholder="e.g. The Orangery"
          onChange={(e) => patchRoom((r) => ({ ...r, name: e.target.value || undefined }), "room-name")}
        />
      </Field>
      {room.name?.trim() ? (
        <>
          <Switch
            label="Show the name on the plan"
            hint={
              room.hideName
                ? "Hidden on the plan and the printout. It still shows in lists and the measurements."
                : "Drag the name on the plan to a spot clear of furniture and doors. Once moved, it's drawn to scale, the size it prints."
            }
            checked={!room.hideName}
            onChange={(shown) => patchRoom((r) => ({ ...r, hideName: shown ? undefined : true }))}
          />
          {room.nameAt && !room.hideName ? (
            <button type="button" className="btn-sm" onClick={() => patchRoom(({ nameAt: _nameAt, ...r }) => r)}>
              Put the name back in the corner
            </button>
          ) : null}
        </>
      ) : null}
      <p className="field-hint" style={{ margin: 0 }}>
        {upm
          ? `Area ${(area / (upm * upm)).toFixed(1)} m² · walls ${(polygonPerimeter(room.points) / upm).toFixed(1)} m`
          : `${room.points.length} walls`}
        {upm && totalGuests > 0 ? ` · ${(area / (upm * upm) / totalGuests).toFixed(2)} m² per guest` : ""}
      </p>
      {roomTemplate ? (
        <div className="fp-room-source">
          <span className="field-hint">{roomTemplate.source ? `From ${roomTemplate.source}` : "Not saved as a room template"}</span>
          {roomTemplate.onSave ? (
            <button type="button" className="btn-sm" onClick={roomTemplate.onSave}>
              <BookmarkPlus size={14} aria-hidden /> {roomTemplate.source ? "Save to template…" : "Save as room template…"}
            </button>
          ) : null}
        </div>
      ) : null}
      {roomGroup ? (
        <div className="fp-room-source">
          <span className="field-hint">Moves with {listNames(roomGroup.names)}, lined up as on the venue map.</span>
          <button type="button" className="btn-sm" onClick={roomGroup.onDetach} title="Take this room out of the group, so it moves on its own">
            <Unlink size={14} aria-hidden /> Detach
          </button>
        </div>
      ) : null}
      <Switch
        label={roomGroup ? "Locked (with its group)" : "Locked"}
        hint={
          roomGroup
            ? "Locks every room in the group, so they stay put while you arrange furniture."
            : "A locked room can't be moved or reshaped on the plan, so it stays put while you arrange furniture."
        }
        checked={roomGroup ? roomGroup.locked : Boolean(room.locked)}
        onChange={(locked) => (roomGroup ? roomGroup.onLock(locked) : patchRoom((r) => ({ ...r, locked: locked || undefined })))}
      />
      <Switch
        label="Context room"
        hint="Drawn faded, for orientation: where guests arrive, where registration is. Left out of floor area and exits."
        checked={Boolean(room.context)}
        onChange={(context) => patchRoom((r) => ({ ...r, context: context || undefined }))}
      />
      <Disclosure
        key={`walls-${room.id}`}
        className="fp-walls"
        defaultOpen={lengths.length <= 8}
        label={
          <>
            Walls <span className="badge">{lengths.length}</span>
          </>
        }
      >
        <p className="field-hint" style={{ margin: "0 0 6px" }}>
          Changing a wall moves the walls after it; the next wall running the same way takes up the difference. Or click a wall on the
          plan to change it there.
        </p>
        <ol className="fp-wall-list">
          {lengths.map((len, i) => (
            <li key={i}>
              <span className="fp-wall-index">{i + 1}</span>
              <NumericInput
                min={upm ? 0.1 : 1}
                step={upm ? 0.1 : 1}
                decimals={2}
                commitOnBlur
                disabled={room.locked}
                aria-label={`Wall ${i + 1} length${upm ? " in metres" : ""}`}
                value={upm ? len / upm : len}
                onCommit={(v) => {
                  if (v == null || v <= 0) return;
                  reshape((pts) => setWallLength(pts, i, upm ? v * upm : v), `wall-${i}`);
                }}
              />
              <span className="fp-wall-unit">{upm ? "m" : ""}</span>
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                title="Split this wall (adds a corner in the middle)"
                aria-label={`Split wall ${i + 1}`}
                disabled={room.locked}
                onClick={() => reshape((pts) => insertCorner(pts, i))}
              >
                <SplitSquareHorizontal size={14} />
              </button>
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                title="Take out the corner at the end of this wall"
                aria-label={`Remove the corner after wall ${i + 1}`}
                disabled={room.locked || room.points.length <= 3}
                onClick={() => reshape((pts) => cleanCorners(removeCorner(pts, (i + 1) % pts.length)))}
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ol>
      </Disclosure>
      <OpeningsFields
        room={room}
        unitsPerMetre={upm}
        patchRoom={patchRoom}
        openingId={openingId}
        onOpeningId={onOpeningId}
        doorways={doorways}
      />
      {onFill ? (
        <button type="button" className="btn-sm" onClick={onFill}>
          Fill with seating or tables…
        </button>
      ) : null}
    </>
  );
}

const OPENING_KIND_OPTIONS = OPENING_KINDS.map((k) => ({ value: k.value, label: k.label }));

/** Where a room's doors can lead, and the room each one opens into on the plan (by opening id). */
export type Doorways = {
  rooms: Array<{ id: string; name: string }>;
  opensInto: Record<string, string>;
  /** On a plan: each partition's room on the other side (null: none) and whether it's open. */
  partitions?: Record<string, { between: string | null; open: boolean }>;
  /** On a plan: open or close a partition (and the one facing it). */
  onPartitionOpen?: (openingId: string, open: boolean) => void;
};

/** Doors, windows and openings: add one, and edit the one picked here or on the plan. */
function OpeningsFields({
  room,
  unitsPerMetre,
  patchRoom,
  openingId,
  onOpeningId,
  doorways
}: {
  room: FloorplanRoomObject;
  unitsPerMetre: number | null;
  patchRoom: (fn: (r: FloorplanRoomObject) => FloorplanRoomObject, key?: string) => void;
  openingId: string | null;
  onOpeningId?: (id: string | null) => void;
  doorways?: Doorways;
}) {
  const upm = unitsPerMetre;
  const lengths = wallLengths(room.points);
  const openings = room.openings ?? [];
  const fmt = (units: number) => (upm ? `${(units / upm).toFixed(2).replace(/\.?0+$/, "")} m` : `${Math.round(units)}`);

  const add = (kind: FloorplanOpeningKind) => {
    const o = newOpening(room, kind, upm ?? DEFAULT_UNITS_PER_METRE);
    patchRoom((r) => ({ ...r, openings: [...(r.openings ?? []), o] }));
    onOpeningId?.(o.id);
  };
  /** Change one opening, keeping it on its wall. */
  const patch = (id: string, fn: (o: FloorplanOpening) => FloorplanOpening, key?: string) =>
    patchRoom(
      (r) => ({
        ...r,
        openings: (r.openings ?? []).map((o) => {
          if (o.id !== id) return o;
          const next = fn(o);
          const len = wallLengths(r.points)[next.wall] ?? 0;
          const width = Math.min(next.width, len);
          return { ...next, width, offset: clampOffset(len, width, next.offset) };
        })
      }),
      key ? `${key}-${id}` : undefined
    );
  const remove = (id: string) => {
    patchRoom((r) => ({ ...r, openings: (r.openings ?? []).filter((o) => o.id !== id) }));
    onOpeningId?.(null);
  };

  return (
    <Field label="Doors and windows" as="div">
      <div className="fp-opening-add">
        {OPENING_KINDS.map((k) => (
          <button key={k.value} type="button" className="btn-sm" disabled={room.locked} onClick={() => add(k.value)}>
            + {k.label}
          </button>
        ))}
      </div>
      {openings.length ? (
        <ul className="fp-opening-list">
          {openings.map((o) => {
            const on = o.id === openingId;
            const len = lengths[o.wall] ?? 0;
            return (
              <li key={o.id} className={on ? "fp-opening-item fp-opening-item--on" : "fp-opening-item"}>
                <button type="button" className="fp-opening-summary" onClick={() => onOpeningId?.(on ? null : o.id)} aria-expanded={on}>
                  <span>
                    {o.label?.trim() || openingKindLabel(o.kind)}
                    {o.exit && o.kind !== "partition" ? <span className="fp-exit-tag">Exit</span> : null}
                    {o.kind === "partition" && doorways?.partitions?.[o.id]?.open ? <span className="fp-exit-tag fp-open-tag">Open</span> : null}
                  </span>
                  <span className="field-hint">
                    Wall {o.wall + 1} · {fmt(o.width)}
                  </span>
                </button>
                {on ? (
                  <div className="stack">
                    <Segmented
                      size="sm"
                      aria-label="Kind"
                      value={o.kind}
                      options={OPENING_KIND_OPTIONS}
                      onChange={(kind) =>
                        patch(o.id, (x) => {
                          // A width still at the old kind's usual size moves to the new kind's.
                          const was = OPENING_KINDS.find((k) => k.value === x.kind)?.widthM;
                          const now = OPENING_KINDS.find((k) => k.value === kind)?.widthM;
                          const k = upm ?? DEFAULT_UNITS_PER_METRE;
                          // (A partition's usual width is the whole wall.)
                          const usual =
                            was != null &&
                            (was === Infinity ? x.width >= (lengths[x.wall] ?? 0) - 0.01 * k : Math.abs(x.width - was * k) < 0.01 * k);
                          return { ...x, kind, width: usual && now != null ? now * k : x.width };
                        })
                      }
                    />
                    <div className="form-grid">
                      <Field label="Wall">
                        <select
                          value={o.wall}
                          disabled={room.locked}
                          onChange={(e) => {
                            const wall = Number(e.target.value);
                            patch(o.id, (x) => ({ ...x, wall, offset: (lengths[wall] ?? 0) / 2 }));
                          }}
                        >
                          {lengths.map((l, i) => (
                            <option key={i} value={i}>
                              Wall {i + 1} ({fmt(l)})
                            </option>
                          ))}
                        </select>
                      </Field>
                      <LengthField
                        label="Width (m)"
                        units={o.width}
                        upm={upm}
                        min={1}
                        onChange={(width) => patch(o.id, (x) => ({ ...x, width }), "opening-width")}
                      />
                      <LengthField
                        label="From the corner (m)"
                        units={Math.max(0, clampOffset(len, Math.min(o.width, len), o.offset) - Math.min(o.width, len) / 2)}
                        upm={upm}
                        min={0}
                        hint={`From the start of wall ${o.wall + 1} to the near side`}
                        onChange={(v) => patch(o.id, (x) => ({ ...x, offset: v + Math.min(x.width, len) / 2 }), "opening-offset")}
                      />
                    </div>
                    <OpeningGaps room={room} opening={o} fmt={fmt} />
                    {isDoor(o) ? (
                      <div className="form-grid">
                        <Field label="Opens" as="div">
                          <Segmented
                            size="sm"
                            aria-label="Opens"
                            value={o.swing ?? "in"}
                            options={[
                              { value: "in", label: "Inwards" },
                              { value: "out", label: "Outwards" }
                            ]}
                            onChange={(swing) => patch(o.id, (x) => ({ ...x, swing: swing === "in" ? undefined : swing }))}
                          />
                        </Field>
                        {o.kind === "door" ? (
                          <Field label="Hinge" as="div">
                            <Segmented
                              size="sm"
                              aria-label="Hinge side"
                              value={o.hinge ?? "start"}
                              options={[
                                { value: "start", label: `Corner ${o.wall + 1} side` },
                                { value: "end", label: `Corner ${((o.wall + 1) % lengths.length) + 1} side` }
                              ]}
                              onChange={(hinge) => patch(o.id, (x) => ({ ...x, hinge: hinge === "start" ? undefined : hinge }))}
                            />
                          </Field>
                        ) : null}
                      </div>
                    ) : null}
                    <Field label="Label">
                      <input
                        value={o.label ?? ""}
                        placeholder={o.exit ? "Exit" : "e.g. Main doors"}
                        onChange={(e) => patch(o.id, (x) => ({ ...x, label: e.target.value || undefined }), "opening-label")}
                      />
                    </Field>
                    {o.kind === "partition" ? (
                      doorways?.onPartitionOpen && doorways.partitions?.[o.id] ? (
                        <Switch
                          label="Open"
                          hint={
                            doorways.partitions[o.id].between
                              ? `Between ${room.name?.trim() || "this room"} and ${doorways.partitions[o.id].between}. Open, the two count as one space and Fill an area runs across both.`
                              : "No room on the other side on this plan, so it's drawn closed."
                          }
                          disabled={!doorways.partitions[o.id].between}
                          checked={doorways.partitions[o.id].open}
                          onChange={(open) => doorways.onPartitionOpen?.(o.id, open)}
                        />
                      ) : (
                        <p className="field-hint" style={{ margin: 0 }}>
                          An openable wall. Open or close it on each plan; facing partitions in rooms next door pair up.
                        </p>
                      )
                    ) : null}
                    {o.kind !== "window" && o.kind !== "partition" ? (
                      <Field
                        label="Leads to"
                        hint={
                          doorways?.opensInto[o.id]
                            ? `Opens into ${doorways.opensInto[o.id]} on this plan.`
                            : "Shown on the door when the room it leads to isn't drawn next to it."
                        }
                      >
                        <select
                          value={o.leadsTo ?? ""}
                          onChange={(e) => patch(o.id, (x) => ({ ...x, leadsTo: e.target.value || undefined }))}
                        >
                          <option value="">Not set</option>
                          <option value="outside">Outside</option>
                          {(doorways?.rooms ?? []).map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                          {o.leadsTo && o.leadsTo !== "outside" && !doorways?.rooms.some((r) => r.id === o.leadsTo) ? (
                            <option value={o.leadsTo}>A room not in this venue</option>
                          ) : null}
                        </select>
                      </Field>
                    ) : null}
                    {o.kind !== "window" && o.kind !== "partition" ? (
                      <Switch
                        label="Exit"
                        hint="Counts towards the room's exits, and the plan's unless it opens into another of the plan's rooms."
                        checked={Boolean(o.exit)}
                        onChange={(exit) => patch(o.id, (x) => ({ ...x, exit: exit || undefined }))}
                      />
                    ) : null}
                    <button type="button" className="btn-sm btn-danger" onClick={() => remove(o.id)}>
                      <Trash2 size={14} aria-hidden /> Remove {openingKindLabel(o.kind).toLowerCase()}
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="field-hint" style={{ margin: "4px 0 0" }}>
          New ones go in the middle of the longest wall; drag them along the walls on the plan.
        </p>
      )}
    </Field>
  );
}
