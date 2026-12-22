import { after, NextResponse } from "next/server";
import { recordActivity } from "@/lib/audit/activity";
import { setSessionCookie } from "@/lib/auth/currentUser";
import { clientAddress, startAddressTry } from "@/lib/auth/loginThrottle";
import { hashPassword } from "@/lib/auth/password";
import { claimSetupLink, isSetupCodeValid, saveSetupAdmin } from "@/lib/auth/setupLink";
import { setupBodySchema } from "@/lib/validation/userSchemas";

const BAD_LINK = "This setup link isn't valid. It may have expired or already been used.";

/** Sets an admin's password from a one-time setup link, and signs them in. Open to anyone: the code is what protects it. */
export async function POST(request: Request) {
  const parsed = setupBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  }
  const { code, password } = parsed.data;
  const address = clientAddress(request);
  let claimed = false;
  try {
    const addressTry = await startAddressTry(address);
    if (addressTry.blockedMinutes > 0) {
      return NextResponse.json({ error: "Too many tries from this network. Please wait 15 minutes." }, { status: 429 });
    }
    /* Checked before the slow password hash, so wrong codes cost the server little. */
    if (!(await isSetupCodeValid(code))) return NextResponse.json({ error: BAD_LINK }, { status: 403 });
    const passwordHash = await hashPassword(password);
    const link = await claimSetupLink(code);
    if (!link) return NextResponse.json({ error: BAD_LINK }, { status: 403 });
    claimed = true;

    const user = await saveSetupAdmin({ ...link, passwordHash });
    await addressTry.succeeded().catch((error) => console.error(error));
    after(() =>
      recordActivity({
        orgId: user.orgId,
        userId: user.id,
        who: user.name,
        action: "Set their password with a setup link",
        method: "POST",
        path: "/api/auth/setup",
        address,
        outcome: "ok"
      })
    );
    const response = NextResponse.json({ ok: true });
    await setSessionCookie(response, user);
    return response;
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      {
        error: claimed
          ? "Something went wrong after the link was used. Try signing in with your new password; if that fails, make a new link."
          : "Your password couldn't be saved. Please try again."
      },
      { status: 500 }
    );
  }
}
