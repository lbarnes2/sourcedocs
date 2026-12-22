"use client";

import { type InputHTMLAttributes, useEffect, useRef, useState } from "react";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange" | "min" | "max"> & {
  /** null shows an empty field. */
  value: number | null;
  /** Called with in-range values while typing, and with the clamped value on blur / Enter. */
  onCommit: (value: number | null) => void;
  min?: number;
  max?: number;
  integer?: boolean;
  /** Decimal places shown when the field isn't being edited. */
  decimals?: number;
  /** Clearing the field commits null instead of putting the last value back. */
  allowEmpty?: boolean;
  /**
   * Hold the value until Enter or leaving the field, for values that throw things away on the way past
   * (typing "12" m for a wall goes through 1 m, which would push its doors along).
   */
  commitOnBlur?: boolean;
};

function format(value: number | null, decimals: number): string {
  if (value == null || !Number.isFinite(value)) return "";
  const f = 10 ** decimals;
  return String(Math.round(value * f) / f);
}

/**
 * A number field that lets you type freely. The draft text is kept locally: values outside
 * `min`–`max` (like the "3" on the way to "30") are held back rather than clamped mid-keystroke,
 * and the field is tidied up when it loses focus. Leaving a field nobody typed in changes nothing: what it
 * shows is rounded, so committing that would nudge the real value. Give it a `key` that follows the thing
 * being edited, so what's typed for one thing can't land on another.
 */
export function NumericInput({
  value,
  onCommit,
  min,
  max,
  integer = false,
  decimals = 2,
  allowEmpty = false,
  commitOnBlur = false,
  onBlur,
  onKeyDown,
  onFocus,
  ...rest
}: Props) {
  const [text, setText] = useState(() => format(value, decimals));
  const focused = useRef(false);
  /** Typed in since the field was focused or last settled. */
  const touched = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(format(value, decimals));
  }, [value, decimals]);

  const parse = (raw: string): number | null => {
    if (raw.trim() === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  };

  const inRange = (n: number) =>
    (min == null || n >= min) && (max == null || n <= max) && (!integer || Number.isInteger(n));

  const settle = () => {
    if (!touched.current) {
      setText(format(value, decimals));
      return;
    }
    touched.current = false;
    const n = parse(text);
    if (n == null) {
      if (allowEmpty) {
        if (value != null) onCommit(null);
        setText("");
      } else {
        setText(format(value, decimals));
      }
      return;
    }
    let next = integer ? Math.round(n) : n;
    if (min != null) next = Math.max(min, next);
    if (max != null) next = Math.min(max, next);
    if (next !== value) onCommit(next);
    setText(format(next, decimals));
  };

  // The field going away (another object picked) counts as leaving it, for a value still being held.
  const settleRef = useRef(settle);
  settleRef.current = settle;
  const holdsRef = useRef(commitOnBlur);
  holdsRef.current = commitOnBlur;
  useEffect(
    () => () => {
      if (holdsRef.current) settleRef.current();
    },
    []
  );

  return (
    <input
      {...rest}
      type="number"
      min={min}
      max={max}
      value={text}
      onFocus={(e) => {
        focused.current = true;
        onFocus?.(e);
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        touched.current = true;
        if (commitOnBlur) return;
        const n = parse(raw);
        if (n != null && inRange(n) && n !== value) onCommit(n);
      }}
      onBlur={(e) => {
        focused.current = false;
        settle();
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          settle();
          (e.target as HTMLInputElement).select();
        }
        // Escape gives up a value that's still being held.
        if (e.key === "Escape" && commitOnBlur) {
          touched.current = false;
          setText(format(value, decimals));
        }
        onKeyDown?.(e);
      }}
    />
  );
}
