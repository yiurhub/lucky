import type { StructuredPatchHunk } from "diff";
import * as React from "react";
import { memo } from "react";
import { Box, NoSelect, RawAnsi, useTheme, useSettings, isFullscreenEnvEnabled } from "../design-system/ink.js";
import sliceAnsi from "slice-ansi";
import { expectColorDiff } from "./color-diff.js";
import { StructuredDiffFallback } from "./Fallback.js";

type Props = {
  patch: StructuredPatchHunk;
  dim: boolean;
  filePath: string;
  firstLine: string | null;
  fileContent?: string;
  width: number;
  skipHighlighting?: boolean;
};

/**
 * REPL.tsx renders <Messages> at two disjoint tree positions (transcript
 * early-return vs prompt-mode nested in FullscreenLayout), so ctrl+o
 * unmounts/remounts the entire message tree and React's memo cache is lost.
 * Keep both the NAPI result AND the pre-split gutter/content columns at
 * module level so the only work on remount is a WeakMap lookup plus two
 * <ink-raw-ansi> leaves — not a fresh syntax highlight, nor N sliceAnsi
 * calls + 6N Yoga nodes.
 *
 * PR #21439 (fullscreen default-on) made gutterWidth>0 the default path,
 * reactivating the per-line <DiffLine> branch that PR #20378 had bypassed.
 * Caching the split here restores the O(1)-leaves-per-diff invariant.
 */
type CachedRender = {
  lines: string[];
  // Two RawAnsi columns replace what was N DiffLine rows. sliceAnsi work
  // moves from per-remount to cold-cache-only; parseToSpans is eliminated
  // entirely (RawAnsi bypasses Ansi parsing).
  gutterWidth: number;
  gutters: string[] | null;
  contents: string[] | null;
};
const RENDER_CACHE = new WeakMap<StructuredPatchHunk, Map<string, CachedRender>>();

// Gutter width matches the Rust module's layout: marker (1) + space +
// right-aligned line number (max_digits) + space. Depends only on patch
// identity (the WeakMap key), so it's cacheable alongside the NAPI output.
function computeGutterWidth(patch: StructuredPatchHunk): number {
  const maxLineNumber = Math.max(
    patch.oldStart + patch.oldLines - 1,
    patch.newStart + patch.newLines - 1,
    1,
  );
  return maxLineNumber.toString().length + 3;
}

function renderColorDiff(
  patch: StructuredPatchHunk,
  firstLine: string | null,
  filePath: string,
  fileContent: string | null,
  theme: string,
  width: number,
  dim: boolean,
  splitGutter: boolean,
): CachedRender | null {
  const ColorDiff = expectColorDiff();
  if (!ColorDiff) return null;
  // Defensive: if the gutter would eat the whole render width (narrow
  // terminal), skip the split. Rust already wraps to `width` so the
  // single-column output stays correct; we just lose noSelect.
  const rawGutterWidth = splitGutter ? computeGutterWidth(patch) : 0;
  const gutterWidth = rawGutterWidth > 0 && rawGutterWidth < width ? rawGutterWidth : 0;
  const key = `${theme}|${width}|${dim ? 1 : 0}|${gutterWidth}|${firstLine ?? ""}|${filePath}`;
  let perHunk = RENDER_CACHE.get(patch);
  const hit = perHunk?.get(key);
  if (hit) return hit;
  const lines = new (ColorDiff as any)(patch, firstLine, filePath, fileContent).render(theme, width, dim);
  if (lines === null) return null;
  // Pre-split the gutter column once (cold-cache). sliceAnsi preserves
  // styles across the cut; the Rust module already pads the gutter to
  // gutterWidth so the narrow RawAnsi column's width matches its cells.
  let gutters: string[] | null = null;
  let contents: string[] | null = null;
  if (gutterWidth > 0) {
    gutters = lines.map((l: string) => sliceAnsi(l, 0, gutterWidth));
    contents = lines.map((l: string) => sliceAnsi(l, gutterWidth));
  }
  const entry: CachedRender = { lines, gutterWidth, gutters, contents };
  if (!perHunk) {
    perHunk = new Map();
    RENDER_CACHE.set(patch, perHunk);
  }
  // Cap the inner map: width is part of the key, so terminal resize while a
  // diff is visible accumulates a full render copy per distinct width.
  if (perHunk.size >= 4) perHunk.clear();
  perHunk.set(key, entry);
  return entry;
}

export const StructuredDiff = memo(function StructuredDiff(props: Props) {
  const {
    patch,
    dim,
    filePath,
    firstLine,
    fileContent,
    width,
    skipHighlighting: rawSkip,
  } = props;
  const skipHighlighting = rawSkip ?? false;
  const [theme] = useTheme();
  const settings = useSettings();
  const syntaxHighlightingDisabled = settings.syntaxHighlightingDisabled ?? false;
  const safeWidth = Math.max(1, Math.floor(width));
  // Only split out a noSelect gutter in fullscreen mode — terminal native
  // selection is used otherwise and noSelect is meaningless.
  const splitGutter = isFullscreenEnvEnabled();
  const cached =
    skipHighlighting || syntaxHighlightingDisabled
      ? null
      : renderColorDiff(
          patch,
          firstLine,
          filePath,
          fileContent ?? null,
          theme,
          safeWidth,
          dim,
          splitGutter,
        );

  if (!cached) {
    return (
      <Box>
        <StructuredDiffFallback patch={patch} dim={dim} width={width} />
      </Box>
    );
  }
  const { lines, gutterWidth, gutters, contents } = cached;
  // Two-column layout: gutter (noSelect) + content. NoSelect marks the
  // Box's computed bounds non-selectable; RawAnsi's measur func sets
  // rawHeight=lines.length, so one tall leaf gets the same noSelect
  // coverage N per-row Boxes would — without the per-row Yoga cost.
  if (gutterWidth > 0 && gutters && contents) {
    return (
      <Box flexDirection="row">
        <NoSelect fromLeftEdge>
          <RawAnsi lines={gutters} width={gutterWidth} />
        </NoSelect>
        <RawAnsi lines={contents} width={safeWidth - gutterWidth} />
      </Box>
    );
  }
  return (
    <Box>
      <RawAnsi lines={lines} width={safeWidth} />
    </Box>
  );
});