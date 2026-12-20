/** A sign title as one line, for places that name the sign rather than draw it (slide names, file names). */
export function titleOnOneLine(title: string): string {
  return title.replace(/\s+/g, " ").trim();
}
