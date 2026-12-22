/** Letters that don't come apart into a plain letter and an accent. */
const PLAIN: Record<string, string> = { ß: "ss", æ: "ae", Æ: "AE", œ: "oe", Œ: "OE", ø: "o", Ø: "O", ł: "l", Ł: "L", đ: "d", Đ: "D", ð: "d", Ð: "D", þ: "th", Þ: "Th", ı: "i" };

/** "Café Zoë" → "Cafe Zoe". */
export function withoutAccents(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[ßæÆœŒøØłŁđĐðÐþÞı]/g, (letter) => PLAIN[letter]);
}

/** "Zoë & Tom's Café" → "zoe-tom-s-cafe"; empty when nothing in the name can be kept. */
export function fileSlug(name: string): string {
  return withoutAccents(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

/** A readable file name for a Content-Disposition header, which only takes plain letters. */
export function headerFileName(name: string, fallback: string): string {
  return withoutAccents(name).replace(/[^\w .()&-]+/g, "").trim() || fallback;
}

/** A readable file name for a download the page names itself: any letters, but nothing a computer refuses. */
export function downloadName(name: string, fallback: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, "").trim() || fallback;
}
