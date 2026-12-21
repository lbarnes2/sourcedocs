/** "jo SMITH-o'neil" → "Jo Smith-O'neil": for guest lists typed in capitals. */
export function toTitleCaseName(name: string): string {
  return name
    .trim()
    .split(/(\s+)/)
    .map((segment) => {
      if (/^\s+$/.test(segment)) return segment;
      return segment
        .split(/([-'])/)
        .map((token) => {
          if (token === "-" || token === "'") return token;
          const lowered = token.toLowerCase();
          return lowered.charAt(0).toUpperCase() + lowered.slice(1);
        })
        .join("");
    })
    .join("");
}
