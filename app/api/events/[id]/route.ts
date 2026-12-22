import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { EventNotFoundError, deleteEvent, getEvent, updateEvent } from "@/lib/events/store";
import { errorMessage } from "@/lib/http/errorMessage";
import { eventUpdateSchema } from "@/lib/validation/eventSchemas";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Ctx) {
  try {
    const event = await getEvent((await context.params).id);
    if (!event) return NextResponse.json({ error: "Event not found." }, { status: 404 });
    return NextResponse.json({ event });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to load the event.") }, { status: 400 });
  }
}

/** Saves the details that were sent and leaves the rest, and the links, as stored. */
export const PATCH = logged(async (request: Request, context: Ctx) => {
  const { id } = await context.params;
  const body: unknown = await request.json().catch(() => null);
  const parsed = eventUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid event — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  // A cleared detail parses to undefined, as does one that wasn't sent: only the ones sent are applied.
  const sent = Object.fromEntries(Object.entries(parsed.data).filter(([key]) => key in (body as object)));
  try {
    return NextResponse.json({ event: await updateEvent(id, (event) => ({ ...event, ...sent })) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to save the event.") }, { status: error instanceof EventNotFoundError ? 404 : 400 });
  }
});

/** Deletes the event only: the documents it links to are kept. */
export const DELETE = logged(async (_request: Request, context: Ctx) => {
  try {
    await deleteEvent((await context.params).id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to delete the event.") }, { status: 400 });
  }
});
