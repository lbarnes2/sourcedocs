/**
 * One-time links for choosing an admin's password in the browser (/setup), made on someone's own machine by
 * `npm run create-admin -- … --link <site>`. There is only ever one: making another replaces it.
 *
 * Only a hash of the link's code is stored, and it says which account the link is for: nothing the browser
 * sends can change that. The code is random (256 bits), so a plain hash is enough.
 */
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { DEFAULT_ORG_ID } from "@/lib/auth/organisations";
import { mutateUsers } from "@/lib/auth/userStore";
import { withKeyLock } from "@/lib/storage/keyedLock";
import { isR2Configured, r2GetObjectUtf8WithEtag, r2PutObjectUtf8IfUnchanged } from "@/lib/storage/r2";
import type { StoredUser } from "@/types/auth";

/** scripts/create-admin.mjs writes the same locations and shape. */
const R2_KEY = "auth/setup-link.json";
const FS_PATH = path.join(process.cwd(), "data", "setup-link.json");

const setupLinkSchema = z.object({
  codeHash: z.string().regex(/^[0-9a-f]{64}$/),
  email: z.string().email(),
  name: z.string().trim().min(1).max(120),
  expiresAt: z.string().datetime(),
  usedAt: z.string().nullable()
});
type SetupLink = z.infer<typeof setupLinkSchema>;

async function read(): Promise<{ link: SetupLink; etag: string | null } | null> {
  let raw: string;
  let etag: string | null = null;
  if (isR2Configured()) {
    const got = await r2GetObjectUtf8WithEtag(R2_KEY);
    if (!got) return null;
    raw = got.body;
    etag = got.etag;
  } else {
    try {
      raw = await fs.readFile(FS_PATH, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  return { link: setupLinkSchema.parse(JSON.parse(raw)), etag };
}

function matches(link: SetupLink, code: string): boolean {
  const given = createHash("sha256").update(code).digest();
  return !link.usedAt && Date.parse(link.expiresAt) > Date.now() && timingSafeEqual(given, Buffer.from(link.codeHash, "hex"));
}

/** Whether the code would work now, without using it up. */
export async function isSetupCodeValid(code: string): Promise<boolean> {
  const got = await read();
  return got !== null && matches(got.link, code);
}

/** Uses the code up. Null when it's wrong, expired or already used; of two uses at once, only one gets the link. */
export async function claimSetupLink(code: string): Promise<{ email: string; name: string } | null> {
  return withKeyLock("setup-link", async () => {
    const got = await read();
    if (!got || !matches(got.link, code)) return null;
    const body = JSON.stringify({ ...got.link, usedAt: new Date().toISOString() }, null, 2);
    if (isR2Configured()) {
      if (!(await r2PutObjectUtf8IfUnchanged(R2_KEY, body, got.etag))) return null;
    } else {
      await fs.writeFile(FS_PATH, body, "utf8");
    }
    return { email: got.link.email, name: got.link.name };
  });
}

/** Creates the admin, or resets the account already there, as scripts/create-admin.mjs does (applyAdmin). */
export async function saveSetupAdmin(input: { email: string; name: string; passwordHash: string }): Promise<StoredUser> {
  const now = new Date().toISOString();
  return mutateUsers((users) => {
    const index = users.findIndex((u) => u.email === input.email);
    const before = index < 0 ? null : users[index];
    const user: StoredUser = {
      id: before?.id ?? randomUUID(),
      orgId: before?.orgId ?? DEFAULT_ORG_ID,
      email: input.email,
      name: input.name,
      role: "admin",
      passwordHash: input.passwordHash,
      active: true,
      mustChangePassword: false,
      sessionVersion: before ? before.sessionVersion + 1 : 0,
      createdAt: before?.createdAt ?? now,
      updatedAt: now
    };
    if (before) users[index] = user;
    else users.push(user);
    return { users, result: user };
  });
}
