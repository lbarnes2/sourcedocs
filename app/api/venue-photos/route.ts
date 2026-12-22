import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { saveVenuePhoto } from "@/lib/venues/photos";

/** Upload a photo of a venue or room (already shrunk by the browser). It's kept when the venue is saved. */
export const POST = logged(async (request: Request) => {
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json({ error: "Expected multipart field \"file\" with image data." }, { status: 400 });
    }
    const key = await saveVenuePhoto(Buffer.from(await file.arrayBuffer()));
    return NextResponse.json({ ok: true, key });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Upload failed.") }, { status: 400 });
  }
});
