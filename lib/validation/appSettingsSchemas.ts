import { z } from "zod";

export const appSettingsSchema = z.object({
  contactPhone: z.string().max(100).transform((s) => s.trim()),
  contactWebsites: z.string().max(300).transform((s) => s.trim()),
  defaultDisplayBackgroundKey: z.string().min(1).max(512),
  mazemap: z
    .object({
      link: z.string().trim().min(1).max(1_000),
      config: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/).optional(),
      campuses: z.array(z.object({ id: z.number().int().positive(), name: z.string().trim().min(1).max(200) })).min(1).max(100)
    })
    .nullable()
});
