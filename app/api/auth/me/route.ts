import { NextResponse } from "next/server";
import { getSession, sessionIsStale, setSessionCookie, toCurrentUser } from "@/lib/auth/currentUser";
import { sessionMatchesAccount } from "@/lib/auth/session";
import { getUserByIdCached } from "@/lib/auth/userStore";

/** The signed-in user. Also refreshes the cookie when an admin has changed the account since sign-in. */
export async function GET() {
  const session = await getSession();
  const stored = session ? await getUserByIdCached(session.uid, (u) => sessionMatchesAccount(session, u)) : null;
  if (!session || !stored || !stored.active || stored.sessionVersion !== session.sv) {
    return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  }
  const user = toCurrentUser(stored);
  const response = NextResponse.json({ user });
  if (sessionIsStale(session, stored)) await setSessionCookie(response, stored);
  return response;
}
