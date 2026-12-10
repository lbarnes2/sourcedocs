import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/http/errorMessage";
import { deleteScreen, updateScreen } from "@/lib/screens/store";
import { updateScreenSchema } from "@/lib/validation/screenSchemas";

type Ctx = { params: Promise<{ id: string }> };

/** Rename, move, rotate or clear a screen, or give it a new link (`newCode: true`). */
export async function PATCH(request: Request, context: Ctx) {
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
}

/** Remove a screen: its link stops working. */
export async function DELETE(_request: Request, context: Ctx) {
  const { id } = await context.params;
  try {
    const removed = await deleteScreen(id);
    if (!removed) return NextResponse.json({ error: "That screen no longer exists." }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not remove the screen.") }, { status: 400 });
  }
}
