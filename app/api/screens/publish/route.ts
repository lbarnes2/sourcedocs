import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { publishToScreens } from "@/lib/screens/store";
import { publishScreenFieldsSchema } from "@/lib/validation/screenSchemas";

/**
 * Show a picture on one or more screens. Multipart form: `file` (PNG or JPEG, already sized by the
 * browser), `screenIds` (JSON array), `mode` (`add` or `replace`), `title`, `width` and `height`.
 */
export const POST = logged(async (request: Request) => {
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json({ error: "Expected multipart field \"file\" with image data." }, { status: 400 });
    }
    let screenIds: unknown;
    try {
      screenIds = JSON.parse(String(form.get("screenIds") ?? "[]"));
    } catch {
      screenIds = null;
    }
    const fields = publishScreenFieldsSchema.safeParse({
      screenIds,
      mode: form.get("mode") ?? undefined,
      title: form.get("title") ?? "",
      width: form.get("width"),
      height: form.get("height")
    });
    if (!fields.success) return NextResponse.json({ error: errorMessage(fields.error, "Invalid request.") }, { status: 400 });
    const { screenIds: ids, mode, ...details } = fields.data;
    const screens = await publishToScreens(ids, Buffer.from(await file.arrayBuffer()), details, mode);
    return NextResponse.json({ screens });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not send to the screen.") }, { status: 400 });
  }
});
