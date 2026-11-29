import { NextResponse } from "next/server";
import { z } from "zod";
import { errorMessage } from "@/lib/http/errorMessage";
import { venueIdSchema } from "@/lib/validation/venueSchemas";
import { mergeVenues } from "@/lib/venues/merge";
import { deleteVenue, getVenue, updateVenue } from "@/lib/venues/store";

type Ctx = { params: Promise<{ id: string }> };

const mergeSchema = z.object({
  sourceId: venueIdSchema,
  /** Where the source venue's own sign pack goes; ignored when it has none. */
  sourcePackTo: z.union([z.literal("venue"), z.literal("discard"), z.object({ roomId: z.string().min(1).max(100) })])
});

/** Merge another venue into this one, then delete it. Returns the merged venue. */
export async function POST(request: Request, context: Ctx) {
  const { id } = await context.params;
  const parsed = mergeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid merge — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  try {
    const source = await getVenue(parsed.data.sourceId);
    if (!source) return NextResponse.json({ error: "The venue to merge in wasn't found." }, { status: 404 });
    const venue = await updateVenue(id, (target) => mergeVenues(target, source, parsed.data.sourcePackTo));
    // Only once the merged venue is safely written.
    await deleteVenue(source.id);
    return NextResponse.json({ venue });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to merge the venues.") }, { status: 400 });
  }
}
