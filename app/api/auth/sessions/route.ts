import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { getSession, setSessionCookie } from "@/lib/auth/currentUser";
import { listUsers, updateUser } from "@/lib/auth/userStore";

/** "Sign out of other devices": every other session ends; this one gets a fresh cookie. */
export const DELETE = logged(async () => {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  try {
    const user = (await listUsers()).find((u) => u.id === session.uid);
    if (!user || !user.active || user.sessionVersion !== session.sv) {
      return NextResponse.json({ error: "Please sign in." }, { status: 401 });
    }
    const updated = await updateUser(user.id, (u) => ({ ...u, sessionVersion: u.sessionVersion + 1 }));
    if (!updated) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
    const response = NextResponse.json({ ok: true });
    await setSessionCookie(response, updated, session);
    return response;
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Could not sign out other devices. Please try again." }, { status: 500 });
  }
});
