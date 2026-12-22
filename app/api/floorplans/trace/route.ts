import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { saveTraceImage } from "@/lib/floorplans/traceImages";

/** Upload an image to trace a room over. It's kept with the room when the room is saved. */
export const POST = logged(async (request: Request) => {
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json({ error: "Expected multipart field \"file\" with image data." }, { status: 400 });
    }
    const key = await saveTraceImage(Buffer.from(await file.arrayBuffer()), file.name);
    return NextResponse.json({ ok: true, key });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Upload failed.") }, { status: 400 });
  }
});
