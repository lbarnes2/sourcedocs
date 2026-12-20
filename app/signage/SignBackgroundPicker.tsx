"use client";

import { LogoPicker } from "@/app/components/LogoPicker";
import { SIGN_BACKGROUND_BORDER } from "@/lib/displayBackgrounds/margins";

export type PosterItem = { key: string; label: string; assetUrl: string };

/** Empty Belly posters and the Settings default for signs, as the signage forms need them. */
export type SignPosters = { items: PosterItem[]; defaultKey: string | null };

/**
 * What a sign prints on: the Settings default, the coloured border, or an Empty Belly poster.
 * `value` is "" for the default, `SIGN_BACKGROUND_BORDER`, or a poster key — as the sign APIs take it.
 */
export function SignBackgroundPicker({
  posters,
  value,
  onChange,
  disabled,
  posterFits
}: {
  posters: SignPosters;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** False when none of the signs are portrait A4 or A3, so they'll have the border whatever is chosen. */
  posterFits: boolean;
}) {
  const defaultPoster = posters.items.find((p) => p.key === posters.defaultKey);
  const chosenPoster =
    value === SIGN_BACKGROUND_BORDER ? null : value ? posters.items.find((p) => p.key === value) : defaultPoster;
  return (
    <div className="stack stack--sm">
      <LogoPicker
        title="Prints on"
        items={posters.items}
        value={value}
        onChange={onChange}
        emptyOption={{
          label: defaultPoster ? `Default (${defaultPoster.label})` : "Default (coloured border)",
          value: "",
          assetUrl: defaultPoster?.assetUrl
        }}
        secondaryEmptyOption={{ label: "Coloured border", value: SIGN_BACKGROUND_BORDER }}
        disabled={disabled}
        manageHref="/settings"
        manageLabel="Manage posters"
        emptyText="No Empty Belly posters yet."
        portrait
      />
      {chosenPoster && !posterFits ? (
        <p className="field-hint" style={{ margin: 0 }}>
          Posters print on portrait A4 and A3 signs only; this one will have the coloured border.
        </p>
      ) : null}
    </div>
  );
}

/** Loads the posters and the default for signs; an empty list if either can't be read. */
export async function loadSignPosters(): Promise<SignPosters> {
  try {
    const [bgRes, appRes] = await Promise.all([fetch("/api/settings/backgrounds"), fetch("/api/settings")]);
    const items = bgRes.ok ? ((await bgRes.json()) as { items: PosterItem[] }).items : [];
    const defaultKey = appRes.ok ? ((await appRes.json()) as { defaultSignBackgroundKey?: string | null }).defaultSignBackgroundKey ?? null : null;
    return { items, defaultKey };
  } catch {
    return { items: [], defaultKey: null };
  }
}
