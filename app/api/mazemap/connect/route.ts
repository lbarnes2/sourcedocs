import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { z } from "zod";
import { connectMazemap, MazemapError } from "@/lib/mazemap/client";

const bodySchema = z.object({ link: z.string().trim().min(1, "Paste a MazeMap link.").max(1_000) });

/** Check a pasted MazeMap link and list the campuses it opens. Nothing is saved: the Settings page saves it. */
export const POST = logged(async (request: Request) => {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Paste a MazeMap link." }, { status: 400 });
  try {
    const connection = await connectMazemap(parsed.data.link);
    return NextResponse.json({ link: parsed.data.link, ...connection });
  } catch (error) {
    const message = error instanceof MazemapError ? error.message : "Couldn't check that link with MazeMap.";
    return NextResponse.json({ error: message }, { status: error instanceof MazemapError ? 400 : 502 });
  }
});
