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
  roomIds: z.array(idSchema).max(200)
};

export const eventCreateSchema = z.object({
  ...detailFields,
  roomIds: detailFields.roomIds.default([]),
  links: z.array(eventLinkSchema).max(limits.MAX_EVENT_LINKS).default([])
});

/** Only the details that changed are sent, so two people editing different ones don't undo each other. */
export const eventUpdateSchema = z.object(detailFields).partial();

export const eventUnlinkSchema = eventLinkSchema.pick({ kind: true, id: true });
