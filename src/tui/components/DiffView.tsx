import React, { type FC } from "react";
import { Box, Text, useWindowSize } from "ink";
import { DiffPrimitive } from "@/tui/stubs/aui-react-ink.js";
import { MarkdownText } from "@/tui/stubs/aui-react-ink-markdown.js";
import { structuredPatch, parsePatch, type StructuredPatchHunk } from "diff";
import { sizes, glyphs, spacing } from "@/tui/design/tokens.js";
import { StructuredDiffList as CcStructuredDiffList } from "./StructuredDiff/StructuredDiffList.js";

// ── FoldResult ──

export const FoldResult: FC<{ text: string }> = ({ text }) => {
  const lines = text.split("\n");
  if (lines.length <= sizes.foldMax) return <MarkdownText text={text} />;
  return <FoldedView lines={lines} />;
};

/** Folded (>foldMax) result. Renders the first `foldMax` lines and a
 *  `... more lines` fold for the tail. No reveal animation — the streaming
 *  text already conveys the "fresh result" feel without a cursor blink. */
const FoldedView: FC<{ lines: string[] }> = ({ lines }) => {
  const file = { lines: lines.map((content): any => ({ type: "normal" as const, content })), additions: 0, deletions: 0 };
  return (
    <DiffPrimitive.Root files={[file]} width="100%">
      <DiffPrimitive.Content
        fileIndex={0}
        showLineNumbers={false}
        maxLines={Math.max(1, sizes.foldMax)}
        renderLine={({ line }: { line: { content: string } }) => (
          <Box width="100%"><Text dimColor>{line.content}</Text></Box>
        )}
        renderFold={({ region }: { region: { hiddenCount: number } }) => (
          <Box><Text dimColor>│ ... ({region.hiddenCount} more lines)</Text></Box>
        )}
      />
    </DiffPrimitive.Root>
  );
};

// ── CC diff utils (preserved for the per-tool *ToolDiff components) ──

export type FileEdit = { old_string: string; new_string: string; replace_all?: boolean };

const CONTEXT_LINES = 3;

/** Compute the structured diff for `edits` applied to `fileContents`.
 *  Mirrors CC's `getPatchForDisplay` but trimmed for the TUI: no ampersand
 *  escape round-trip (terminal output preserves `&`), no analytics hook,
 *  no timeout — small edits only, called from a Suspense body that already
 *  off-loads to a microtask. Returns an empty array on diff failure. */
export function getPatchForDisplay({
  filePath,
  fileContents,
  edits,
  ignoreWhitespace = false,
}: {
  filePath: string;
  fileContents: string;
  edits: FileEdit[];
  ignoreWhitespace?: boolean;
}): StructuredPatchHunk[] {
  const next = edits.reduce((p, edit) => {
    const replace_all = edit.replace_all ?? false;
    return replace_all ? p.split(edit.old_string).join(edit.new_string) : p.replace(edit.old_string, edit.new_string);
  }, fileContents);
  const result = structuredPatch(
    filePath,
    filePath,
    fileContents,
    next,
    undefined,
    undefined,
    { context: CONTEXT_LINES, ignoreWhitespace },
  );
  return result?.hunks ?? [];
}

/** Compute a structured patch between two arbitrary contents (no edits
 *  applied). Used by FileWrite/SedEdit paths where the caller already knows
 *  the before/after strings. */
export function getPatchFromContents({
  filePath,
  oldContent,
  newContent,
  ignoreWhitespace = false,
}: {
  filePath: string;
  oldContent: string;
  newContent: string;
  ignoreWhitespace?: boolean;
}): StructuredPatchHunk[] {
  const result = structuredPatch(
    filePath,
    filePath,
    oldContent,
    newContent,
    undefined,
    undefined,
    { context: CONTEXT_LINES, ignoreWhitespace },
  );
  return result?.hunks ?? [];
}

/** Result shape every per-tool loader returns. `firstLine` is for shebang
 *  detection in syntax highlighters (we don't highlight yet but CC-style
 *  consumers may); `fileContent` is the full pre-edit text for downstream
 *  context (multiline-string detection etc). */
export type DiffData = {
  patch: StructuredPatchHunk[];
  firstLine: string | null;
  fileContent: string | undefined;
};

/** Async loader used by *ToolDiff components: read the file (if it exists),
 *  apply edits in-memory, diff against the on-disk content, and resolve with
 *  the structured patch. Falls back to diffing the edit inputs against
 *  themselves when the file is missing / unreadable — matches CC's
 *  `diffToolInputsOnly` behaviour so users still see what changed even if the
 *  path doesn't exist yet (e.g. write-before-create). */
export async function loadFileDiffData(
  filePath: string,
  edits: FileEdit[],
): Promise<DiffData> {
  const valid = edits.filter(e => e.old_string != null && e.new_string != null);
  if (valid.length === 0) {
    return { patch: [], firstLine: null, fileContent: undefined };
  }
  let fileContent: string | undefined;
  try {
    const fs = await import("node:fs/promises");
    fileContent = await fs.readFile(filePath, "utf8");
  } catch {
    fileContent = undefined;
  }
  const patch = getPatchForDisplay({
    filePath,
    fileContents: fileContent ?? "",
    edits: valid,
  });
  return {
    patch,
    firstLine: fileContent ? (fileContent.split("\n", 1)[0] ?? null) : null,
    fileContent,
  };
}

/** Wrap a diff body in a dashed single border. `placeholder` is the
 *  Suspense fallback content (`<Text dimColor>…</Text>`) shown while the
 *  promise resolves — the surrounding `<Suspense>` boundary catches the
 *  thrown promise and substitutes this. */
export const DiffFrame: FC<{ children?: React.ReactNode; placeholder?: boolean }> = ({
  children,
  placeholder,
}) => (
  <Box flexDirection="column">
    <Box
      borderStyle="single"
      flexDirection="column"
      borderLeft={false}
      borderRight={false}
      borderTop={false}
      borderBottom={false}
    >
      {placeholder ? <Text dimColor>…</Text> : children}
    </Box>
  </Box>
);

// ── StructuredDiffList facade ──

/** Delegates to the verbatim CC renderer (`src/tui/cc/StructuredDiffList.js`),
 *  defaulting `dim` / `firstLine` so call sites that omit them — the per-tool
 *  `*ToolDiff` components — compile unchanged while now rendering through CC's
 *  real word-level `StructuredDiffFallback`. */
export const StructuredDiffList: FC<{
  hunks: StructuredPatchHunk[];
  filePath: string;
  width: number;
  dim?: boolean;
  firstLine?: string | null;
  fileContent?: string;
}> = ({ dim = false, firstLine = null, ...rest }) => (
  <CcStructuredDiffList {...rest} dim={dim} firstLine={firstLine} />
);

// ── Result / approval diff (CC StructuredDiffList over a unified-diff string) ──

/** Strip the write/update tool's metadata preamble (`[WRITE OK]…`, `mode:`,
 *  `snapshot:…`) so `parsePatch` sees only the git-diff body — those leading
 *  non-diff lines would otherwise corrupt path/hunk parsing. Slices from the
 *  first git diff header. */
function stripPreamble(text: string): string {
  const m = text.match(/^(diff --git|--- )/m);
  return m?.index ? text.slice(m.index) : text;
}

/** Drop-in CC-faithful renderer for the result and approval paths: parses the
 *  server's unified-diff string (a write/update tool result, or the `a.diff`
 *  preview from `computeApprovalDiff`) into jsdiff hunks and draws each file
 *  via the CC `StructuredDiffList` — `@@` headers, `+/-` line backgrounds and
 *  word-level green/red highlighting, `…` hunk separators. Falls back to
 *  `FoldResult` when the string isn't a parseable diff (a non-diff tool
 *  result), so the card still shows something useful instead of nothing. The
 *  tool card already names the path in its header, so no per-file summary
 *  line is added. */
export const ResultDiff: FC<{ text: string }> = ({ text }) => {
  const { columns } = useWindowSize();
  const files = (parsePatch(stripPreamble(text)) ?? []).map((f) => ({
    filePath: f.newFileName || f.oldFileName || "",
    hunks: f.hunks as StructuredPatchHunk[],
  }));
  const leftOffset = spacing.messageIndent + spacing.resultIndent + glyphs.branch.length + 1;
  const width = Math.max(20, columns - leftOffset);
  if (!files.length || files.every((f) => f.hunks.length === 0)) return <FoldResult text={text} />;
  return (
    <Box flexDirection="column">
      {files.map((f, fi) =>
        f.hunks.length === 0 ? null : (
          <CcStructuredDiffList
            key={fi}
            hunks={f.hunks}
            dim={false}
            width={width}
            filePath={f.filePath}
            firstLine={null}
          />
        ),
      )}
    </Box>
  );
};
