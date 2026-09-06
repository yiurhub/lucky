/** Truncate to `max` UTF-16 code units without splitting a surrogate pair.
 *  A naive `slice(0, max)` can leave a lone high surrogate (emoji, astral
 *  CJK) that renders as U+FFFD and breaks JSON round-trips through the
 *  checkpoint. `codePointAt(max-1) > 0xFFFF` is true iff that index holds a
 *  high surrogate, in which case its low surrogate sits at `max`. */
export function truncateSafe(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.codePointAt(max - 1)! > 0xffff ? s.slice(0, max - 1) : s.slice(0, max);
}
