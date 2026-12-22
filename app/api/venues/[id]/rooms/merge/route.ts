import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { z } from "zod";
import { errorMessage } from "@/lib/http/errorMessage";
import { mergeRooms } from "@/lib/venues/merge";
import { updateVenue } from "@/lib/venues/store";

type Ctx = { params: Promise<{ id: string }> };

const bodySchema = z.object({ fromId: z.string().min(1).max(100), intoId: z.string().min(1).max(100) });

/** Fold one of the venue's rooms into another. Returns the venue and the merged room's id. */
export const POST = logged(async (request: Request, context: Ctx) => {
  const { id } = await context.params;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pick the two rooms to merge." }, { status: 400 });
  try {
    let roomId = "";
    const venue = await updateVenue(id, (stored) => {
      const result = mergeRooms(stored, parsed.data.fromId, parsed.data.intoId);
      roomId = result.roomId;
      return result.venue;
    });
    return NextResponse.json({ venue, roomId });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Couldn't merge the rooms.") }, { status: 400 });
  }
});
