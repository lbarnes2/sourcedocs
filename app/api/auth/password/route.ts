import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { getSession, setSessionCookie } from "@/lib/auth/currentUser";
import { clientAddress, startAccountTry, startAddressTry } from "@/lib/auth/loginThrottle";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { listUsers, updateUser } from "@/lib/auth/userStore";
import { changePasswordBodySchema } from "@/lib/validation/userSchemas";

/** Change your own password. Also how a temporary password set by an admin gets replaced. */
export const POST = logged(async (request: Request) => {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Please sign in." }, { status: 401 });

  const parsed = changePasswordBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  }
  const { currentPassword, newPassword } = parsed.data;

  try {
    /* Fresh read, not the permission cache: the hash must be current. */
    const user = (await listUsers()).find((u) => u.id === session.uid);
    if (!user || !user.active || user.sessionVersion !== session.sv) {
      return NextResponse.json({ error: "Please sign in." }, { status: 401 });
    }
    /* The same limits as signing in: a session left open mustn't allow endless guesses at the password. */
    const addressTry = await startAddressTry(clientAddress(request));
    const accountTry = addressTry.blockedMinutes > 0 ? addressTry : await startAccountTry(user);
    const minutes = accountTry.blockedMinutes;
    if (minutes > 0) {
      return NextResponse.json(
        { error: `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` },
        { status: 429 }
      );
    }
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
      return NextResponse.json({ error: "Current password is incorrect." }, { status: 403 });
    }
    await Promise.all([addressTry.succeeded(), accountTry.succeeded()]);
    if (currentPassword === newPassword) {
      return NextResponse.json({ error: "Choose a password different from the current one." }, { status: 400 });
    }

    const passwordHash = await hashPassword(newPassword);
    /* A new session version signs out every other device; this one gets a fresh cookie below. */
    const updated = await updateUser(user.id, (u) => ({
      ...u,
      passwordHash,
      mustChangePassword: false,
      sessionVersion: u.sessionVersion + 1
    }));
    if (!updated) return NextResponse.json({ error: "Please sign in." }, { status: 401 });

    const response = NextResponse.json({ ok: true });
    await setSessionCookie(response, updated);
    return response;
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Could not change password. Please try again." }, { status: 500 });
  }
});
