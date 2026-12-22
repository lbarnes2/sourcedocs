const SEPARATOR = /([-'’.])/;

function titleCaseWord(word: string, after: string | undefined): string {
  const lower = word.toLowerCase();
  const upper = word.toUpperCase();
  // Already a mix of capitals and small letters (McDonald, DeLuca): someone typed it that way on purpose.
  // "jOHN" is caps lock, though.
  const capsLock = word.length > 1 && word === lower.charAt(0) + upper.slice(1);
  if (word !== lower && word !== upper && !capsLock) return word;
  // The end of "James's".
  if (lower === "s" && (after === "'" || after === "’")) return lower;
  if (/^mc\p{L}{3,}$/u.test(lower)) return `Mc${lower.charAt(2).toUpperCase()}${lower.slice(3)}`;
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** "jo SMITH-O'NEIL" → "Jo Smith-O'Neil": for guest lists typed in capitals. */
export function toTitleCaseName(name: string): string {
  return name
    .trim()
    .split(/(\s+)/)
    .map((segment) => {
      const parts = segment.split(SEPARATOR);
      return parts.map((part, i) => (i % 2 ? part : titleCaseWord(part, parts[i - 1]))).join("");
    })
    .join("");
}
