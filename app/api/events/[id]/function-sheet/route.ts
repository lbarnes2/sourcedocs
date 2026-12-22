import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { getEvent } from "@/lib/events/store";
import { loadFunctionSheet } from "@/lib/events/functionSheet";
import { headerFileName } from "@/lib/fileNames";
import { errorMessage } from "@/lib/http/errorMessage";
import { renderFunctionSheetPdf } from "@/lib/pdf/functionSheetPdf";

type Ctx = { params: Promise<{ id: string }> };

/** The event's function sheet PDF, from the event and its documents as saved now. */
export const GET = logged(async (_request: Request, context: Ctx) => {
  try {
    const event = await getEvent((await context.params).id);
    if (!event) return NextResponse.json({ error: "Event not found." }, { status: 404 });
    const bytes = await renderFunctionSheetPdf(await loadFunctionSheet(event));
    const filename = `${headerFileName(event.name, "Event")} - function sheet.pdf`;
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store"
      }
    });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Couldn't make the function sheet.") }, { status: 400 });
  }
});
