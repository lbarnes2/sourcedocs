import { NextResponse } from "next/server";
import { getDummyHash, verifyPassword } from "@/lib/auth/password";
import { recordActivity } from "@/lib/audit/activity";
import { setSessionCookie } from "@/lib/auth/currentUser";
import { addressBlockedMinutes, clientAddress, recordAddressFailure } from "@/lib/auth/loginThrottle";
import { findUserByEmail, updateUser } from "@/lib/auth/userStore";
import type { StoredUser } from "@/types/auth";
import { loginBodySchema } from "@/lib/validation/userSchemas";

const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MINUTES = 15;
const BAD_LOGIN = "Email or password is incorrect.";

function logSignIn(user: StoredUser, address: string, action: string, outcome: "ok" | "denied") {
  return recordActivity({
    orgId: user.orgId,
    userId: user.id,
    who: user.name,
    action,
    method: "POST",
    path: "/api/auth/login",
    address,
    outcome
  });
}

export async function POST(request: Request) {
  const parsed = loginBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: BAD_LOGIN }, { status: 400 });
  const { email, password } = parsed.data;

  const address = clientAddress(request);
  try {
    const blocked = await addressBlockedMinutes(address);
    if (blocked > 0) {
      return NextResponse.json(
        { error: `Too many failed sign-ins from this network. Try again in ${blocked} minute${blocked === 1 ? "" : "s"}.` },
        { status: 429 }
      );
    }

    const user = await findUserByEmail(email);
    if (!user || !user.active) {
      await verifyPassword(password, await getDummyHash());
      await recordAddressFailure(address);
      return NextResponse.json({ error: BAD_LOGIN }, { status: 401 });
    }

    if (user.lockedUntil && Date.parse(user.lockedUntil) > Date.now()) {
      const minutes = Math.ceil((Date.parse(user.lockedUntil) - Date.now()) / 60_000);
      await logSignIn(user, address, "Tried to sign in while locked", "denied");
      return NextResponse.json(
        { error: `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` },
        { status: 429 }
      );
    }

    if (!(await verifyPassword(password, user.passwordHash))) {
      await updateUser(user.id, (u) => {
        const failedLogins = u.failedLogins + 1;
        return failedLogins >= MAX_FAILED_LOGINS
          ? { ...u, failedLogins: 0, lockedUntil: new Date(Date.now() + LOCKOUT_MINUTES * 60_000).toISOString() }
          : { ...u, failedLogins };
      });
      await recordAddressFailure(address);
      await logSignIn(user, address, "Sign-in failed (wrong password)", "denied");
      return NextResponse.json({ error: BAD_LOGIN }, { status: 401 });
    }

    if (user.failedLogins > 0 || user.lockedUntil) {
      await updateUser(user.id, (u) => ({ ...u, failedLogins: 0, lockedUntil: null }));
    }

    await logSignIn(user, address, "Signed in", "ok");
    const response = NextResponse.json({ ok: true, mustChangePassword: user.mustChangePassword });
    await setSessionCookie(response, user);
    return response;
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Sign-in failed. Please try again." }, { status: 500 });
  }
}
