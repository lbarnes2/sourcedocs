/**
 * The Signage tool's section of a venue: its sign pack. Reading packs tolerantly, turning the older
 * signage venue profiles into packs, and the profile view the sign generator works from.
 */
import { defaultSignageTheme } from "@/lib/defaults";
import { PAPER_SIZE_VALUES } from "@/lib/paperSizes";
import type { SignageArrowDirection, Venue, VenueSignagePack, VenueSignageProfile, VenueSignageSlot } from "@/types";

const ARROWS: SignageArrowDirection[] = [
  "none",
  "up",
  "down",
  "left",
  "right",
  "upLeft",
  "upRight",
  "downLeft",
  "downRight",
  "cornerUpLeft",
  "cornerUpRight",
  "cornerRightUp",
  "cornerRightDown",
  "cornerDownRight",
  "cornerDownLeft",
  "cornerLeftDown",
  "cornerLeftUp",
  "turnAround"
];

function normalizeArrow(value: unknown): SignageArrowDirection {
  return typeof value === "string" && (ARROWS as string[]).includes(value) ? (value as SignageArrowDirection) : "none";
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeSlot(raw: unknown): VenueSignageSlot {
  if (!raw || typeof raw !== "object") {
    return { count: 1, paperSize: "A4", orientation: "portrait", arrow: "none" };
  }
  const o = raw as Record<string, unknown>;
  const count = Math.max(1, Math.min(500, Math.floor(Number(o.count) || 1)));
  const paperSize =
    typeof o.paperSize === "string" && (PAPER_SIZE_VALUES as readonly string[]).includes(o.paperSize)
      ? (o.paperSize as VenueSignageSlot["paperSize"])
      : "A4";
  const orientation = o.orientation === "landscape" ? "landscape" : "portrait";
  const message = text(o.message);
  return { count, paperSize, orientation, arrow: normalizeArrow(o.arrow), ...(message ? { message } : {}) };
}

/** A stored pack, with anything missing or malformed filled with defaults. */
export function normalizeSignagePack(raw: unknown): VenueSignagePack | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const slots = (Array.isArray(o.slots) ? o.slots : []).map(normalizeSlot);
  const themeRaw = o.theme && typeof o.theme === "object" ? (o.theme as Record<string, unknown>) : {};
  const colour = (key: keyof typeof defaultSignageTheme) =>
    typeof themeRaw[key] === "string" ? (themeRaw[key] as string) : defaultSignageTheme[key];
  return {
    slots: slots.length ? slots : [normalizeSlot(null)],
    theme: { primaryColor: colour("primaryColor"), accentColor: colour("accentColor"), textColor: colour("textColor") },
    venueLabel: text(o.venueLabel),
    subVenueLabel: text(o.subVenueLabel),
    clientLogoKey: text(o.clientLogoKey)
  };
}

/** An older signage venue profile (`signage/venues/<id>.json`) as a venue's pack and logo. */
export function packFromLegacyProfile(raw: Record<string, unknown>): { pack: VenueSignagePack; logoKey?: string } {
  const pack = normalizeSignagePack({
    slots: raw.slots,
    theme: raw.theme,
    venueLabel: raw.defaultVenueLabel,
    subVenueLabel: raw.defaultSubVenueLabel,
    clientLogoKey: raw.defaultClientLogoKey
  })!;
  return { pack, logoKey: text(raw.defaultVenueLogoKey) };
}

/**
 * What the sign generator prints from: the venue's own pack (if it has one), then each room's pack in
 * room order. A room's pack prints the room's name on its room line unless the pack sets its own.
 */
export function signageProfilesOf(venue: Venue): VenueSignageProfile[] {
  const out: VenueSignageProfile[] = [];
  const base = (p: VenueSignagePack) => ({
    venueId: venue.id,
    venueName: venue.name,
    slots: p.slots,
    theme: p.theme,
    defaultVenueLabel: p.venueLabel,
    defaultVenueLogoKey: venue.logoKey ?? undefined,
    defaultClientLogoKey: p.clientLogoKey
  });
  if (venue.signage) {
    out.push({ ...base(venue.signage), id: venue.id, name: venue.name, defaultSubVenueLabel: venue.signage.subVenueLabel });
  }
  for (const room of venue.rooms) {
    if (!room.signage) continue;
    out.push({
      ...base(room.signage),
      id: `${venue.id}/${room.id}`,
      name: `${venue.name} › ${room.name}`,
      roomId: room.id,
      roomName: room.name,
      defaultSubVenueLabel: room.signage.subVenueLabel ?? room.name
    });
  }
  return out;
}

/** One pack: the venue's own when `roomId` is absent, otherwise that room's. */
export function signageProfileOf(venue: Venue, roomId?: string): VenueSignageProfile | null {
  return signageProfilesOf(venue).find((p) => (roomId ? p.roomId === roomId : !p.roomId)) ?? null;
}
