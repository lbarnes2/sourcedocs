import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { z } from "zod";
import { errorMessage } from "@/lib/http/errorMessage";
import { venueIdSchema } from "@/lib/validation/venueSchemas";
import { mergeVenueAsRoom, mergeVenues } from "@/lib/venues/merge";
import { deleteVenue, getVenue, updateVenue } from "@/lib/venues/store";
import type { Venue } from "@/types";

type Ctx = { params: Promise<{ id: string }> };

const mergeSchema = z.object({
  sourceId: venueIdSchema,
  /**
   * Where the source venue's own sign pack goes; ignored when it has none. Required when both venues
   * have one, so a merge never replaces a pack without being told to.
   */
  sourcePackTo: z
    .union([
      z.literal("venue"),
      z.literal("discard"),
      z.object({ roomId: z.string().min(1).max(100), from: z.enum(["source", "target"]).optional() })
    ])
    .optional(),
  /** "room": the source becomes one of this venue's rooms instead of handing over its rooms. */
  as: z.enum(["venue", "room"]).default("venue"),
  /** With as "room": a new room, or one this venue already has. */
  room: z.union([z.literal("new"), z.object({ roomId: z.string().min(1).max(100) })]).default("new"),
  /** With as "room" into a room that already has a sign pack: keep that one rather than the source's. */
  keepRoomPack: z.boolean().default(false)
});

/** Merge another venue into this one, then delete it. Returns the merged venue. */
export const POST = logged(async (request: Request, context: Ctx) => {
  const { id } = await context.params;
  const parsed = mergeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid merge — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  try {
    const source = await getVenue(parsed.data.sourceId);
    if (!source) return NextResponse.json({ error: "The venue to merge in wasn't found." }, { status: 404 });
    const { as, room, keepRoomPack, sourcePackTo } = parsed.data;
    let before: Venue | null = null;
    const venue = await updateVenue(id, (target) => {
      before = target;
      return as === "room" ? mergeVenueAsRoom(target, source, room, keepRoomPack) : mergeVenues(target, source, sourcePackTo);
    });
    // Only once the merged venue is safely written. If the source can't be deleted, put the target
    // back as it was, so its rooms and packs aren't left in both venues.
    try {
      await deleteVenue(source.id);
    } catch (error) {
      const original = before as Venue | null;
      if (original) await updateVenue(id, () => original).catch(() => undefined);
      throw new Error(`${errorMessage(error, "The merged-in venue couldn't be deleted")}. Nothing was merged; try again.`);
    }
    return NextResponse.json({ venue });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to merge the venues.") }, { status: 400 });
  }
});
