import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { z } from "zod";
import { headerFileName } from "@/lib/fileNames";
import { errorMessage } from "@/lib/http/errorMessage";
import { loadLogoBytesFromKey } from "@/lib/signage/loadLogoBytes";
import { isR2Configured } from "@/lib/storage/r2";
import { renderVenueSummaryPdf } from "@/lib/pdf/venueSummaryPdf";
import { getVenuePhoto } from "@/lib/venues/photos";
import { getVenue } from "@/lib/venues/store";

type Ctx = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  roomIds: z.array(z.string().min(1).max(100)).max(200),
  photos: z.boolean().default(true),
  plans: z.boolean().default(true),
  map: z.boolean().default(true)
});

/** The venue summary PDF: the venue as saved, with the rooms asked for (in that order). */
export const POST = logged(async (request: Request, context: Ctx) => {
  try {
    const { id } = await context.params;
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Choose which rooms to print." }, { status: 400 });
    const venue = await getVenue(id);
    if (!venue) return NextResponse.json({ error: "Venue not found." }, { status: 404 });
    // The logo is a nice extra: print without it rather than fail.
    const logo = venue.logoKey && isR2Configured() ? ((await loadLogoBytesFromKey(venue.logoKey).catch(() => null))?.bytes ?? null) : null;
    const bytes = await renderVenueSummaryPdf({
      venue,
      options: parsed.data,
      logo,
      loadPhoto: async (key) => (await getVenuePhoto(key))?.bytes ?? null
    });
    const filename = `${headerFileName(venue.name, "Venue")} - venue summary.pdf`;
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`
      }
    });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Couldn't make the venue summary.") }, { status: 400 });
  }
});
