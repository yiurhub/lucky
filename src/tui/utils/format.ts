/** Grapheme-safe width + truncation helpers. CC `utils/format.ts`
 *  port — uses `string-width` (already a dep) for column counting so
 *  CJK / emoji / combining marks don't get sliced mid-character. */

import stringWidth from "string-width";

/** String column width on a monospaced terminal. `string-width` already
 *  handles ANSI, CJK, emoji, ZWJ; treat the result as 0 for nullish. */
export function displayWidth(s: string | null | undefined): number {
  if (s == null) return 0;
  return stringWidth(s);
}

/** Truncate to ≤ `maxWidth` columns. Appends `…` when clipped, or
 *  prepends `…` for `truncateStart`. Pass-through when the input
 *  already fits. */
export function truncateToWidth(text: string, maxWidth: number): string;
export function truncateToWidth(text: string, maxWidth: number, fromEnd: true): string;
export function truncateToWidth(text: string, maxWidth: number, fromEnd = false): string {
  if (maxWidth <= 0) return "";
  if (displayWidth(text) <= maxWidth) return text;
  if (maxWidth <= 1) return fromEnd ? "…" : "…";
  if (fromEnd) {
    const out: string[] = [];
    let width = 0;
    for (let i = text.length - 1; i >= 0; i--) {
      const ch = text[i]!;
      const w = stringWidth(ch);
      if (width + w > maxWidth - 1) break;
      out.unshift(ch);
      width += w;
    }
    return "…" + out.join("");
  }
  let width = 0;
  let out = "";
  for (const ch of text) {
    const w = stringWidth(ch);
    if (width + w > maxWidth - 1) break;
    out += ch;
    width += w;
  }
  return out + "…";
}

/** Truncate from the start — `…<tail>`. */
export function truncateStartToWidth(text: string, maxWidth: number): string {
  return truncateToWidth(text, maxWidth, true);
}

/** Truncate from the middle of a path, keeping both head and tail
 *  visible (CC `utils/format.ts:truncatePathMiddle`). For long file
 *  paths the user wants to see the directory prefix and the filename
 *  simultaneously; tail-clip alone hides the directory. */
export function truncatePathMiddle(path: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (displayWidth(path) <= maxWidth) return path;
  if (maxWidth <= 2) return "…";
  const sepIdx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (sepIdx < 0) return truncateToWidth(path, maxWidth);
  const head = path.slice(0, sepIdx + 1);
  const tail = path.slice(sepIdx + 1);
  if (displayWidth(tail) >= maxWidth - 1) return truncateStartToWidth(path, maxWidth);
  const remaining = maxWidth - displayWidth(tail) - 1;
  if (remaining <= 1) return "…" + tail;
  const headBudget = Math.max(1, remaining - 1);
  return truncateToWidth(head, headBudget) + "…" + tail;
}

/** Truncate from the end without appending `…` (the no-ellipsis variant). */
export function truncateToWidthNoEllipsis(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (displayWidth(text) <= maxWidth) return text;
  let width = 0;
  let out = "";
  for (const ch of text) {
    const w = stringWidth(ch);
    if (width + w > maxWidth) break;
    out += ch;
    width += w;
  }
  return out;
}
