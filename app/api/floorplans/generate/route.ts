import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { z } from "zod";
import { floorplanDocumentSchema } from "@/lib/validation/floorplanSchemas";
import { renderFloorplanDocumentPdf } from "@/lib/pdf/floorplanDocumentRender";
import { loadPlanVenues, loadTableGuests } from "@/lib/floorplans/printExtras";
import type { FloorplanDocument } from "@/types";

const bodySchema = z.object({
  floorplan: floorplanDocumentSchema
});

export const POST = logged(async (request: Request) => {
  try {
    const raw = await request.json();
    const parsed = bodySchema.parse(raw);
    const tableGuests = await loadTableGuests(parsed.floorplan.projectId);
    const { roomNames, roomFloors } = await loadPlanVenues(parsed.floorplan as FloorplanDocument);
    const pdfBytes = await renderFloorplanDocumentPdf(parsed.floorplan, { tableGuests, roomNames, roomFloors });
    return new NextResponse(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="floorplan.pdf"'
      }
    });
  } catch (error) {
    const message = errorMessage(error, "Failed to generate floorplan PDF.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
});
