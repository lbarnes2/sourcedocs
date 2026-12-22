import { after, NextResponse } from "next/server";
import { getDummyHash, verifyPassword } from "@/lib/auth/password";
import { recordActivity } from "@/lib/audit/activity";
import { setSessionCookie } from "@/lib/auth/currentUser";
import { clientAddress, startAccountTry, startAddressTry, startUnknownEmailTry } from "@/lib/auth/loginThrottle";
import { findUserByEmail, normalizeEmail } from "@/lib/auth/userStore";
import type { StoredUser } from "@/types/auth";
import { loginBodySchema } from "@/lib/validation/userSchemas";

/** One answer for a wrong password, an unknown email and a locked account, so none can be told apart. */
const BAD_LOGIN = "Email or password is incorrect, or the account is locked.";

/** Written once the answer has gone: waiting for it would make real accounts slower to refuse than unknown ones. */
function logSignIn(user: StoredUser, address: string, action: string, outcome: "ok" | "denied") {
  after(() =>
    recordActivity({
      orgId: user.orgId,
      userId: user.id,
      who: user.name,
      action,
      method: "POST",
      path: "/api/auth/login",
      address,
      outcome
    })
  );
}

export async function POST(request: Request) {
  const parsed = loginBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: BAD_LOGIN }, { status: 400 });
  const { email, password } = parsed.data;

  const address = clientAddress(request);
  try {
    const addressTry = await startAddressTry(address);
    if (addressTry.blockedMinutes > 0) {
      const minutes = addressTry.blockedMinutes;
      return NextResponse.json(
        { error: `Too many failed sign-ins from this network. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` },
        { status: 429 }
      );
    }

    const found = await findUserByEmail(email);
    const user = found?.active ? found : null;
    const accountTry = user ? await startAccountTry(user) : await startUnknownEmailTry(normalizeEmail(email));
    const locked = accountTry.blockedMinutes > 0;
    /* A hash is always checked, but never the real one while the account is locked. */
    const correct = await verifyPassword(password, user && !locked ? user.passwordHash : await getDummyHash());

    if (!user || locked || !correct) {
      if (user) {
        logSignIn(user, address, locked ? "Tried to sign in while locked" : "Sign-in failed (wrong password)", "denied");
      }
      return NextResponse.json({ error: BAD_LOGIN }, { status: 401 });
    }

    await Promise.all([addressTry.succeeded(), accountTry.succeeded()]);
    logSignIn(user, address, "Signed in", "ok");
    const response = NextResponse.json({ ok: true, mustChangePassword: user.mustChangePassword });
    await setSessionCookie(response, user);
    return response;
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Sign-in failed. Please try again." }, { status: 500 });
  }
}
