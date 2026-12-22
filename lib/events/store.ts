/**
 * Events: one JSON file per event, in R2 under `events/` or on disk under `data/events/` (the same
 * switch as the other stores). Every change reads the stored event, changes its part and writes it back.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { currentSavedBy, readSavedBy } from "@/lib/auth/savedBy";
import { assertSafeProfileId, isSafeProfileId } from "@/lib/profiles/profileId";
import { withKeyLock } from "@/lib/storage/keyedLock";
import { isR2Configured, r2DeleteObject, r2GetObjectUtf8, r2ListObjectKeys, r2PutObjectUtf8 } from "@/lib/storage/r2";
import { eventCreateSchema } from "@/lib/validation/eventSchemas";
import type { EventDetails, EventDocumentLink, EventRecord } from "@/types";

const PREFIX = "events/";
const DIR = path.join(process.cwd(), "data", "events");

export class EventNotFoundError extends Error {
  constructor() {
    super("Event not found.");
  }
}

function parseEvent(id: string, raw: string): EventRecord {
  const data = JSON.parse(raw) as Record<string, unknown>;
  const parsed = eventCreateSchema.safeParse(data);
  // Not skipped quietly: a save over an event that can't be read would lose what's in it.
  if (!parsed.success) throw new Error(`The stored event ${id} could not be read.`);
  const when = (v: unknown) => (typeof v === "string" ? v : new Date(0).toISOString());
  const updatedBy = readSavedBy(data.updatedBy);
  return { ...parsed.data, id, createdAt: when(data.createdAt), updatedAt: when(data.updatedAt), ...(updatedBy ? { updatedBy } : {}) };
}

export async function getEvent(id: string): Promise<EventRecord | null> {
  assertSafeProfileId(id);
  let raw: string | null;
  if (isR2Configured()) raw = await r2GetObjectUtf8(`${PREFIX}${id}.json`);
  else {
    try {
      raw = await fs.readFile(path.join(DIR, `${id}.json`), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      raw = null;
    }
  }
  return raw ? parseEvent(id, raw) : null;
}

async function writeEvent(event: EventRecord): Promise<EventRecord> {
  const updatedBy = await currentSavedBy();
  const saved: EventRecord = { ...event, updatedAt: new Date().toISOString(), ...(updatedBy ? { updatedBy } : {}) };
  const body = JSON.stringify(saved, null, 2);
  if (isR2Configured()) await r2PutObjectUtf8(`${PREFIX}${event.id}.json`, body);
  else {
    await fs.mkdir(DIR, { recursive: true });
    await fs.writeFile(path.join(DIR, `${event.id}.json`), body, "utf8");
  }
  return saved;
}

async function listIds(): Promise<string[]> {
  let names: string[];
  if (isR2Configured()) names = (await r2ListObjectKeys(PREFIX)).map((key) => key.slice(PREFIX.length));
  else {
    try {
      names = await fs.readdir(DIR);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      names = [];
    }
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .filter(isSafeProfileId);
}

export async function listEvents(): Promise<EventRecord[]> {
  const events = await Promise.all(
    (await listIds()).map((id) =>
      getEvent(id).catch((error: unknown) => {
        // One damaged file shouldn't hide every other event.
        console.error(`Skipping event ${id}:`, error);
        return null;
      })
    )
  );
  return events.filter((e): e is EventRecord => e != null);
}

export async function createEvent(input: EventDetails & { links: EventDocumentLink[] }): Promise<EventRecord> {
  return writeEvent({ ...input, id: crypto.randomUUID(), createdAt: new Date().toISOString(), updatedAt: "" });
}

export async function updateEvent(id: string, change: (event: EventRecord) => EventRecord): Promise<EventRecord> {
  return withKeyLock(`event:${id}`, async () => {
    const event = await getEvent(id);
    if (!event) throw new EventNotFoundError();
    return writeEvent({ ...change(event), id: event.id });
  });
}

export async function deleteEvent(id: string): Promise<void> {
  assertSafeProfileId(id);
  await withKeyLock(`event:${id}`, async () => {
    if (isR2Configured()) await r2DeleteObject(`${PREFIX}${id}.json`);
    else await fs.rm(path.join(DIR, `${id}.json`), { force: true });
  });
}
