#!/usr/bin/env node
/**
 * Creates an admin account, or resets an existing account's password and makes it an admin
 * (the way back in if every admin is locked out).
 *
 *   npm run create-admin -- you@example.com "Your Name"
 *
 * With --link, prints a one-time link for choosing the password in a browser instead of asking for it here:
 *
 *   npm run create-admin -- you@example.com "Your Name" --link https://your-site.example
 *
 * Uses the R2 bucket from .env.local when R2 is configured, otherwise data/users.json.
 * Must match lib/auth/password.ts (hash format) and lib/auth/userStore.ts (storage locations).
 */
import { createHash, randomBytes, randomUUID, scrypt as scryptCb } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { z } from "zod";

const R2_KEY = "auth/users.json";
const FS_PATH = path.join(process.cwd(), "data", "users.json");
/** The one-time link: must match lib/auth/setupLink.ts. */
const LINK_R2_KEY = "auth/setup-link.json";
const LINK_FS_PATH = path.join(process.cwd(), "data", "setup-link.json");
const LINK_MINUTES = 30;
const MIN_PASSWORD_LENGTH = 12;
/** Must match storedUserSchema in lib/validation/userSchemas.ts: one account it rejects stops the app reading any. */
const emailSchema = z.string().email();
const nameSchema = z.string().trim().min(1).max(120);
const MAX_WRITE_ATTEMPTS = 4;
/** Must match DEFAULT_ORG_ID in lib/auth/organisations.ts. */
const DEFAULT_ORG_ID = "default";

function hashPassword(password) {
  const N = 16384, r = 8, p = 1;
  const salt = randomBytes(16);
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, 64, { N, r, p }, (err, key) =>
      err ? reject(err) : resolve(`scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${key.toString("base64")}`)
    );
  });
}

function r2() {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME } = process.env;
  if (!(R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET_NAME)) return null;
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY }
  });
  return { client, bucket: R2_BUCKET_NAME };
}

/** The accounts file, with the ETag it had (null when there is no file yet, or it is a local one). */
async function readUsers(store) {
  let raw = null;
  let etag = null;
  if (store) {
    try {
      const out = await store.client.send(new GetObjectCommand({ Bucket: store.bucket, Key: R2_KEY }));
      raw = await out.Body.transformToString("utf8");
      etag = out.ETag ?? null;
    } catch (error) {
      if (error?.name !== "NoSuchKey") throw error;
    }
  } else {
    try {
      raw = await fs.readFile(FS_PATH, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (raw === "") throw new Error("The accounts file is blank. Restore it, or delete it to start again.");
  return { file: raw === null ? { version: 1, users: [] } : JSON.parse(raw), etag };
}

/** Returns false if the live copy changed since it was read. */
async function writeUsers(store, file, etag) {
  const body = JSON.stringify(file, null, 2);
  if (store) {
    try {
      await store.client.send(
        new PutObjectCommand({
          Bucket: store.bucket,
          Key: R2_KEY,
          Body: body,
          ContentType: "application/json; charset=utf-8",
          ...(etag ? { IfMatch: etag } : { IfNoneMatch: "*" })
        })
      );
    } catch (error) {
      if (error?.$metadata?.httpStatusCode === 412) return false;
      throw error;
    }
  } else {
    await fs.mkdir(path.dirname(FS_PATH), { recursive: true });
    const temporary = `${FS_PATH}.${randomBytes(4).toString("hex")}.tmp`;
    await fs.writeFile(temporary, body, "utf8");
    await fs.rename(temporary, FS_PATH);
  }
  return true;
}

/** One reader for all prompts. Typed characters are not echoed; piped input works too. */
function createPrompter() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  rl._writeToOutput = () => {};
  const lines = rl[Symbol.asyncIterator]();
  return {
    async askHidden(question) {
      process.stdout.write(question);
      const { value } = await lines.next();
      process.stdout.write("\n");
      return value ?? "";
    },
    close: () => rl.close()
  };
}

/** Adds the admin to `file`, or resets the account already there. Returns true when there was one. */
function applyAdmin(file, { email, name, passwordHash }) {
  const now = new Date().toISOString();
  const existing = file.users.find((u) => u.email === email);
  if (existing) {
    Object.assign(existing, {
      orgId: existing.orgId ?? DEFAULT_ORG_ID,
      name,
      role: "admin",
      passwordHash,
      active: true,
      mustChangePassword: false,
      sessionVersion: (existing.sessionVersion ?? 0) + 1,
      updatedAt: now
    });
    return true;
  }
  file.users.push({
    id: randomUUID(),
    orgId: DEFAULT_ORG_ID,
    email,
    name,
    role: "admin",
    passwordHash,
    active: true,
    mustChangePassword: false,
    sessionVersion: 0,
    createdAt: now,
    updatedAt: now
  });
  return false;
}

/** The site a link should open, or null if it isn't one that keeps the password private on the way. */
function siteOrigin(value) {
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    return url.protocol === "https:" || (local && url.protocol === "http:") ? url.origin : null;
  } catch {
    return null;
  }
}

/** Stores a new link (replacing any earlier one) and prints it. Only a hash of its code is stored. */
async function createLink(store, { email, name, origin }) {
  const code = randomBytes(32).toString("base64url");
  const body = JSON.stringify(
    {
      codeHash: createHash("sha256").update(code).digest("hex"),
      email,
      name,
      expiresAt: new Date(Date.now() + LINK_MINUTES * 60_000).toISOString(),
      usedAt: null
    },
    null,
    2
  );
  if (store) {
    await store.client.send(
      new PutObjectCommand({ Bucket: store.bucket, Key: LINK_R2_KEY, Body: body, ContentType: "application/json; charset=utf-8" })
    );
  } else {
    await fs.mkdir(path.dirname(LINK_FS_PATH), { recursive: true });
    await fs.writeFile(LINK_FS_PATH, body, "utf8");
  }
  console.log(`Setup link for ${email}, saved in ${store ? `R2 bucket "${store.bucket}"` : LINK_FS_PATH}.`);
  console.log(`It works once, within ${LINK_MINUTES} minutes. Anyone who has it can become this admin, so keep it private:\n`);
  console.log(`${origin}/setup#code=${code}&email=${encodeURIComponent(email)}`);
}

async function main() {
  const args = process.argv.slice(2);
  const linkAt = args.indexOf("--link");
  const wantsLink = linkAt >= 0;
  const origin = wantsLink ? siteOrigin(args.splice(linkAt, 2)[1]) : null;
  const [emailArg, ...nameParts] = args;
  const email = emailArg?.trim().toLowerCase();
  const name = nameParts.join(" ").trim();
  if (!email || !name) {
    console.error('Usage: npm run create-admin -- you@example.com "Your Name"');
    process.exit(1);
  }
  if (!emailSchema.safeParse(email).success) {
    console.error(`"${email}" isn't a valid email address.`);
    process.exit(1);
  }
  if (!nameSchema.safeParse(name).success) {
    console.error("The name must be 120 characters or fewer.");
    process.exit(1);
  }

  if (wantsLink) {
    if (!origin) {
      console.error("After --link, give the site's address, starting https:// (or http://localhost).");
      process.exit(1);
    }
    await createLink(r2(), { email, name, origin });
    return;
  }

  const prompter = createPrompter();
  const password = await prompter.askHidden(`Password for ${email} (at least ${MIN_PASSWORD_LENGTH} characters): `);
  if (password.length < MIN_PASSWORD_LENGTH) {
    console.error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    process.exit(1);
  }
  if ((await prompter.askHidden("Repeat password: ")) !== password) {
    console.error("Passwords do not match.");
    process.exit(1);
  }
  prompter.close();

  const store = r2();
  const passwordHash = await hashPassword(password);
  let updated = false;
  let written = false;
  /* If the live site changes an account meanwhile, read it again and make the change to that copy. */
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS && !written; attempt++) {
    const { file, etag } = await readUsers(store);
    updated = applyAdmin(file, { email, name, passwordHash });
    written = await writeUsers(store, file, etag);
  }
  if (!written) throw new Error("Accounts kept changing at the same time. Nothing was saved: please try again.");
  const where = store ? `R2 bucket "${store.bucket}"` : FS_PATH;
  console.log(`${updated ? "Updated" : "Created"} admin ${email} in ${where}.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
