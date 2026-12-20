"use client";

/** Shown under a sign title box, since a one-line box doesn't look as if it takes line breaks. */
export const TITLE_BREAK_HINT = "Press Enter to choose where a line breaks.";

/** A sign title: looks like a one-line box and grows as the user presses Enter for their own line breaks. */
export function TitleInput({
  value,
  onChange,
  maxLength,
  placeholder
}: {
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  placeholder?: string;
}) {
  return (
    <textarea
      className="title-input"
      rows={value.split("\n").length}
      value={value}
      maxLength={maxLength}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
