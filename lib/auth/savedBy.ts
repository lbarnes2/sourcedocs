/**
 * Who is saving, for the "saved by" stamp. Always taken from the signed-in account on the server,
 * never from the request body. Call only from route handlers (it reads the request's cookie).
 */
import { getCurrentUser } from "@/lib/auth/currentUser";
import { savedBySchema } from "@/lib/validation/userSchemas";
import type { SavedBy } from "@/types/auth";

export async function currentSavedBy(): Promise<SavedBy | undefined> {
  /* Outside a request (no cookies to read) there is nobody to credit. */
  const user = await getCurrentUser().catch(() => null);
  return user ? { id: user.id, name: user.name } : undefined;
}

/** A stored stamp, or undefined when it's missing or not one. */
export function readSavedBy(value: unknown): SavedBy | undefined {
  const parsed = savedBySchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
