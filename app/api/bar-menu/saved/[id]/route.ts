import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { deleteSavedBarMenu, getSavedBarMenu } from "@/lib/barMenu/store";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Ctx) {
  const { id } = await context.params;
  try {
    const doc = await getSavedBarMenu(id);
    if (!doc) return NextResponse.json({ error: "Not found." }, { status: 404 });
    return NextResponse.json(doc);
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not load that menu.") }, { status: 400 });
  }
}

export const DELETE = logged(async (_request: Request, context: Ctx) => {
  const { id } = await context.params;
  try {
    await deleteSavedBarMenu(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Delete failed.") }, { status: 400 });
  }
});
