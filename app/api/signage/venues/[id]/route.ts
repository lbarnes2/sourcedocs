import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/http/errorMessage";
import { venueSignagePackSchema } from "@/lib/validation/venueSchemas";
import { updateVenue } from "@/lib/venues/store";

type Ctx = { params: Promise<{ id: string }> };

/** Set up or replace a venue's sign pack. Returns the whole venue. */
export async function PUT(request: Request, context: Ctx) {
  const { id } = await context.params;
  const parsed = venueSignagePackSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid sign pack — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  try {
    return NextResponse.json({ venue: await updateVenue(id, (venue) => ({ ...venue, signage: parsed.data })) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to save the sign pack.") }, { status: 400 });
  }
}

/** Remove a venue's sign pack; the venue and its rooms stay. */
export async function DELETE(_request: Request, context: Ctx) {
  try {
    const { id } = await context.params;
    const venue = await updateVenue(id, ({ signage: _signage, ...rest }) => rest);
    return NextResponse.json({ venue });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Failed to remove the sign pack.") }, { status: 400 });
  }
}
