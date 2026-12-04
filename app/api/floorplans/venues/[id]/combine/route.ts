import { NextResponse } from "next/server";
import { z } from "zod";
import { CombineError, combineRooms } from "@/lib/floorplans/combineRooms";
import { errorMessage } from "@/lib/http/errorMessage";
import { updateVenue } from "@/lib/venues/store";

type Ctx = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  roomIds: z.array(z.string().min(1).max(100)).min(2, "Pick at least two rooms to combine.").max(50),
  keepId: z.string().min(1).max(100),
  name: z.string().trim().min(1, "Give the combined room a name.").max(200)
});

/** Combine adjoining rooms on the venue map into one room with one outline. Returns the venue and the room's id. */
export async function POST(request: Request, context: Ctx) {
  const { id } = await context.params;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: errorMessage(parsed.error, "Pick the rooms to combine.") }, { status: 400 });
  const { roomIds, keepId, name } = parsed.data;
  try {
    let roomId = "";
    let droppedOpenings = 0;
    const venue = await updateVenue(id, (stored) => {
      const result = combineRooms(stored, roomIds, keepId, name);
      roomId = result.roomId;
      droppedOpenings = result.droppedOpenings;
      return result.venue;
    });
    return NextResponse.json({ venue, roomId, droppedOpenings });
  } catch (error) {
    const message = error instanceof CombineError ? error.message : errorMessage(error, "Couldn't combine the rooms.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
