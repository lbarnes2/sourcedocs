import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { deleteScreen, updateScreen } from "@/lib/screens/store";
import { updateScreenSchema } from "@/lib/validation/screenSchemas";

type Ctx = { params: Promise<{ id: string }> };

/** Rename, move, rotate or clear a screen, or give it a new link (`newCode: true`). */
export const PATCH = logged(async (request: Request, context: Ctx) => {
  const { id } = await context.params;
  const parsed = updateScreenSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: errorMessage(parsed.error, "Invalid change.") }, { status: 400 });
  try {
    const screen = await updateScreen(id, parsed.data);
    if (!screen) return NextResponse.json({ error: "That screen no longer exists." }, { status: 404 });
    return NextResponse.json({ screen });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not save the screen.") }, { status: 400 });
  }
});

/** Remove a screen: its link stops working. */
export const DELETE = logged(async (_request: Request, context: Ctx) => {
  const { id } = await context.params;
  try {
    const removed = await deleteScreen(id);
    if (!removed) return NextResponse.json({ error: "That screen no longer exists." }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not remove the screen.") }, { status: 400 });
  }
});
