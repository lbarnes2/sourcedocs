import type { Metadata, Viewport } from "next";
import { cache } from "react";
import { normalizeScreenCode } from "@/lib/screens/code";
import { liveStateOf } from "@/lib/screens/live";
import { getScreenByCode } from "@/lib/screens/store";
import { ScreenDisplay } from "./ScreenDisplay";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ code: string }> };

/** Shared by the metadata and the page, so one page load reads the screen list once. */
const load = cache(async (rawCode: string) => {
  const code = normalizeScreenCode(rawCode);
  if (!code) return { code: null, screen: null };
  return { code, screen: await getScreenByCode(code).catch(() => null) };
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { screen } = await load((await params).code);
  return {
    title: screen ? screen.name : "Screen",
    robots: { index: false, follow: false },
    referrer: "no-referrer"
  };
}

export const viewport: Viewport = { themeColor: "#000000", colorScheme: "dark" };

/**
 * The page a TV opens: the screen's current picture, full screen on black. It checks for a new
 * picture every 30 seconds, so changes show up without touching the TV. No sign-in (see middleware).
 */
export default async function ScreenPage({ params }: Props) {
  const raw = (await params).code;
  const { code, screen } = await load(raw);
  return <ScreenDisplay code={code ?? raw} initial={screen ? liveStateOf(screen) : null} />;
}
