// CC `import { stringWidth } from '../../ink/stringWidth.js'` shim. CC
// uses ink's string-width helper for display-column measurement (CJK
// chars count as 2 columns, ANSI escapes are 0, etc). ink v7 doesn't
// re-export this from its top-level entry, so we wrap the same
// `string-width` semantics: every printable BMP char is 1 column, CJK
// ranges (CJK Unified Ideographs, Hiragana, Katakana, Hangul,
// Fullwidth) count as 2. Ink handles the escape-stripping internally
// before passing the string to us, so we don't need a full-width
// implementation. Good enough for the spinner column-gating math in
// SpinnerAnimationRow.cc:178-194.
const CJK_RANGES: ReadonlyArray<[number, number]> = [
  [0x1100, 0x115F],   // Hangul Jamo
  [0x2E80, 0x303E],   // CJK Radicals + Kangxi
  [0x3041, 0x33FF],   // Hiragana + Katakana + CJK Symbols
  [0x3400, 0x4DBF],   // CJK Unified Ideographs Extension A
  [0x4E00, 0x9FFF],   // CJK Unified Ideographs
  [0xA000, 0xA4CF],   // Yi Syllables
  [0xAC00, 0xD7A3],   // Hangul Syllables
  [0xF900, 0xFAFF],   // CJK Compatibility Ideographs
  [0xFE30, 0xFE4F],   // CJK Compatibility Forms
  [0xFF00, 0xFF60],   // Fullwidth Forms
  [0xFFE0, 0xFFE6],   // Fullwidth Signs
  [0x20000, 0x2FFFD], // CJK Unified Ideographs Extension B+
  [0x30000, 0x3FFFD], // CJK Unified Ideographs Extension G
];

function isWide(cp: number): boolean {
  for (const [lo, hi] of CJK_RANGES) if (cp >= lo && cp <= hi) return true;
  return false;
}

export function stringWidth(s: string): number {
  let w = 0;
  // Code-point iteration (handles surrogate pairs).
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    w += isWide(cp) ? 2 : 1;
  }
  return w;
}
