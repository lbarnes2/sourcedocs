import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { createEvent, listEvents } from "@/lib/events/store";
import { errorMessage } from "@/lib/http/errorMessage";
import { eventCreateSchema } from "@/lib/validation/eventSchemas";

export async function GET() {
  try {
    return NextResponse.json({ events: await listEvents() });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to list events.") }, { status: 500 });
  }
}

export const POST = logged(async (request: Request) => {
  const parsed = eventCreateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid event — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  try {
    return NextResponse.json({ event: await createEvent(parsed.data) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to add the event.") }, { status: 500 });
  }
});
