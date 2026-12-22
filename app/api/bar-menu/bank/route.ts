import { NextResponse } from "next/server";
import { logged } from "@/lib/audit/logged";
import { errorMessage } from "@/lib/http/errorMessage";
import { StaleBankError, getBarProductBank, saveBarProductBank } from "@/lib/barMenu/store";
import { isR2Configured } from "@/lib/storage/r2";
import { barProductBankPutSchema } from "@/lib/validation/barMenuSchemas";

export async function GET() {
  try {
    return NextResponse.json({ storage: isR2Configured() ? "r2" : "local", bank: await getBarProductBank() });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Could not load the product bank.") }, { status: 500 });
  }
}

export const PUT = logged(async (request: Request) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = barProductBankPutSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: `Invalid product bank — ${errorMessage(parsed.error, "check the fields")}` }, { status: 400 });
  }
  const { baseRevision, tiers, categories, products } = parsed.data;
  try {
    return NextResponse.json({ bank: await saveBarProductBank(baseRevision, { tiers, categories, products }) });
  } catch (error) {
    if (error instanceof StaleBankError) {
      return NextResponse.json({ error: error.message, bank: error.current }, { status: 409 });
    }
    return NextResponse.json({ error: errorMessage(error, "Could not save the product bank.") }, { status: 500 });
  }
});
