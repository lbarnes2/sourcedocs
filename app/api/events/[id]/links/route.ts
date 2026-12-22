import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { EventNotFoundError, updateEvent } from "@/lib/events/store";
import { errorMessage } from "@/lib/http/errorMessage";
import { eventLinkSchema, eventUnlinkSchema } from "@/lib/validation/eventSchemas";
import { MAX_EVENT_LINKS } from "@/lib/validation/limits";

type Ctx = { params: Promise<{ id: string }> };

function failed(error: unknown, fallback: string) {
  return NextResponse.json({ error: errorMessage(error, fallback) }, { status: error instanceof EventNotFoundError ? 404 : 400 });
}

/** Links a saved document to the event. Linking it again only refreshes its name. */
export const POST = logged(async (request: Request, context: Ctx) => {
  const parsed = eventLinkSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return failed(parsed.error, "Invalid document.");
  const link = parsed.data;
  try {
    const event = await updateEvent((await context.params).id, (stored) => {
      const same = (l: { kind: string; id: string }) => l.kind === link.kind && l.id === link.id;
      if (stored.links.some(same)) return { ...stored, links: stored.links.map((l) => (same(l) ? link : l)) };
      if (stored.links.length >= MAX_EVENT_LINKS) throw new Error(`An event can hold at most ${MAX_EVENT_LINKS} documents.`);
      return { ...stored, links: [...stored.links, link] };
    });
    return NextResponse.json({ event });
  } catch (error) {
    return failed(error, "Failed to add it to the event.");
  }
});

/** Takes a document off the event. The document itself is kept. */
export const DELETE = logged(async (request: Request, context: Ctx) => {
  const parsed = eventUnlinkSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return failed(parsed.error, "Invalid document.");
  const { kind, id: documentId } = parsed.data;
  try {
    const event = await updateEvent((await context.params).id, (stored) => ({
      ...stored,
      links: stored.links.filter((l) => !(l.kind === kind && l.id === documentId))
    }));
    return NextResponse.json({ event });
  } catch (error) {
    return failed(error, "Failed to take it off the event.");
  }
});
