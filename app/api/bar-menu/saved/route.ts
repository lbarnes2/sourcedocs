import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { currentSavedBy } from "@/lib/auth/savedBy";
import { errorMessage } from "@/lib/http/errorMessage";
import { listSavedBarMenus, putSavedBarMenu, safeBarMenuId } from "@/lib/barMenu/store";
import { isR2Configured } from "@/lib/storage/r2";
import { barMenuSavePutBodySchema } from "@/lib/validation/barMenuSchemas";
import { BAR_MENU_JSON_SCHEMA_VERSION, type BarMenuSavedFile } from "@/types/barMenu";

export async function GET() {
  try {
    return NextResponse.json({ storage: isR2Configured() ? "r2" : "local", items: await listSavedBarMenus() });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not list bar menus.") }, { status: 500 });
  }
}

export const PUT = logged(async (request: Request) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = barMenuSavePutBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid menu — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  const { id: bodyId, name, ...rest } = parsed.data;
  const id = safeBarMenuId(bodyId?.trim() || randomUUID());
  const doc: BarMenuSavedFile = {
    ...rest,
    schemaVersion: BAR_MENU_JSON_SCHEMA_VERSION,
    savedAt: new Date().toISOString(),
    savedBy: await currentSavedBy(),
    name: name.trim() || "Untitled bar menu"
  };
  try {
    await putSavedBarMenu(id, doc);
    return NextResponse.json({ ok: true, id, savedAt: doc.savedAt });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Save failed.") }, { status: 400 });
  }
});
