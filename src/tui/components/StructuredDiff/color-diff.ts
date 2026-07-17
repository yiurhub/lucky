import type { StructuredPatchHunk } from "diff";

/** NAPI colour-diff is CC-internal (a tree-sitter syntax-highlighting engine
 *  bound to CC's ink fork) and is not portable. Gate it off: `expectColorDiff`
 *  always returns `null` at runtime, so `StructuredDiff` renders the pure-JS
 *  `StructuredDiffFallback` (word-level green / red) — the same renderer CC
 *  uses with syntax highlighting off. The constructor type below keeps the
 *  verbatim `StructuredDiff.tsx` body type-checking even though that branch is
 *  unreachable. */
type ColorDiffInstance = {
  render(theme: string, width: number, dim: boolean): string[] | null;
};
type ColorDiffCtor = new (
  patch: StructuredPatchHunk,
  firstLine: string | null,
  filePath: string,
  fileContent: string | null,
) => ColorDiffInstance;

export function expectColorDiff(): ColorDiffCtor | null {
  return null;
}
