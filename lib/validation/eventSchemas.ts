import { z } from "zod";
import { isIsoDate } from "@/lib/events/date";
import * as limits from "@/lib/validation/limits";

/** Blank text is stored as nothing at all. */
const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((s) => s?.trim() || undefined);

const optionalDate = z
  .string()
  .nullish()
  .transform((s) => s?.trim() || undefined)
  .refine((s) => s === undefined || isIsoDate(s), "Enter a real date.");

const idSchema = z.string().trim().min(1).max(200);

const optionalTime = z
  .string()
  .nullish()
  .transform((s) => s?.trim() || undefined)
  .refine((s) => s === undefined || /^([01]\d|2[0-3]):[0-5]\d$/.test(s), "Enter times as 24-hour HH:MM.");

const runningOrderItemSchema = z.object({
  id: idSchema,
  day: optionalDate,
  time: optionalTime,
  endTime: optionalTime,
  what: z.string().max(500).transform((s) => s.trim()),
  roomId: optionalText(200),
  notes: optionalText(2000)
});

const teamMemberSchema = z.object({
  id: idSchema,
  role: z.string().max(120).transform((s) => s.trim()),
  name: z.string().max(200).transform((s) => s.trim())
});

export const eventLinkSchema = z.object({
  kind: z.enum(["banqueting", "floorplan", "buffetMenu", "barMenu"]),
  id: idSchema,
  // Tools allow longer names than an event needs to keep.
  name: z.string().transform((s) => s.trim().slice(0, 300) || "Untitled")
});

const detailFields = {
  name: z.string().trim().min(1, "Give the event a name.").max(limits.MAX_EVENT_RECORD_NAME_CHARS),
  number: optionalText(limits.MAX_EVENT_NUMBER_CHARS),
  date: optionalDate,
  endDate: optionalDate,
  dateText: optionalText(limits.MAX_SIGNAGE_EVENT_DATE_CHARS),
  clientName: optionalText(200),
  clientLogoKey: optionalText(512),
  notes: optionalText(10_000),
  venueId: optionalText(200),
  roomIds: z.array(idSchema).max(200),
  runningOrder: z.array(runningOrderItemSchema).max(limits.MAX_RUNNING_ORDER_ITEMS),
  team: z.array(teamMemberSchema).max(limits.MAX_TEAM_MEMBERS),
  setupNotes: optionalText(limits.MAX_FUNCTION_SHEET_NOTE_CHARS),
  cateringNotes: optionalText(limits.MAX_FUNCTION_SHEET_NOTE_CHARS),
  avNotes: optionalText(limits.MAX_FUNCTION_SHEET_NOTE_CHARS),
  staffingNotes: optionalText(limits.MAX_FUNCTION_SHEET_NOTE_CHARS)
};

export const eventCreateSchema = z.object({
  ...detailFields,
  roomIds: detailFields.roomIds.default([]),
  // Events saved before the function sheet have none of these.
  runningOrder: detailFields.runningOrder.default([]),
  team: detailFields.team.default([]),
  links: z.array(eventLinkSchema).max(limits.MAX_EVENT_LINKS).default([])
});

/** Only the details that changed are sent, so two people editing different ones don't undo each other. */
export const eventUpdateSchema = z.object(detailFields).partial();

export const eventUnlinkSchema = eventLinkSchema.pick({ kind: true, id: true });
