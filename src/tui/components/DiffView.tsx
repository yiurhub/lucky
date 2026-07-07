import React, { type FC } from "react";
import { Box, Text, useWindowSize } from "ink";
import { DiffPrimitive } from "@assistant-ui/react-ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";
import parseDiff from "gitdiff-parser";
import { colors, sizes, glyphs, spacing } from "../design/tokens.js";
import { useReveal } from "../anim/index.js";

// ── FoldResult ──

export const FoldResult: FC<{ text: string }> = ({ text }) => {
  const lines = text.split("\n");
  if (lines.length <= sizes.foldMax) return <MarkdownText text={text} />;
  return <FoldedView lines={lines} />;
};

/** Folded (>foldMax) result with a bounded line-reveal animation: the visible
 *  window grows over ~30 ticks so a fresh tool result "draws in" under its
 *  `⎿` connector, then settles with a `... more lines` fold for the tail. */
const FoldedView: FC<{ lines: string[] }> = ({ lines }) => {
  const visible = useReveal(sizes.foldMax);
  const file = { lines: lines.map((content): any => ({ type: "normal" as const, content })), additions: 0, deletions: 0 };
  return (
    <DiffPrimitive.Root files={[file]} width="100%">
      <DiffPrimitive.Content
        fileIndex={0}
        showLineNumbers={false}
        maxLines={Math.max(1, Math.min(visible, sizes.foldMax))}
        renderLine={({ line }) => (
          <Box width="100%"><Text dimColor>{line.content}</Text></Box>
        )}
        renderFold={({ region }) => (
          <Box><Text dimColor>│ ... ({region.hiddenCount} more lines)</Text></Box>
        )}
      />
    </DiffPrimitive.Root>
  );
};

// ── Diff ──

/** Strip the write/update tool's metadata preamble (`[WRITE OK]…`, `mode:`,
 *  `snapshot:…`) so `parseDiff` sees only the git-diff body — those leading
 *  non-diff lines would otherwise corrupt path/hunk parsing. Slices from the
 *  first git diff header. */
function stripPreamble(text: string): string {
  const m = text.match(/^(diff --git|--- )/m);
  return m?.index ? text.slice(m.index) : text;
}

/** Width of the line-number gutter: digits of the largest line number, ≥3. */
function lineNumberWidth(lines: { oldLineNumber?: number; newLineNumber?: number }[]): number {
  let max = 0;
  for (const l of lines) {
    const n = Math.max(l.oldLineNumber ?? 0, l.newLineNumber ?? 0);
    if (n > max) max = n;
  }
  return Math.max(3, String(max).length);
}

function convertToDiffFiles(parsed: any): any[] {
  return parsed.map((f: any) => {
    let additions = 0;
    let deletions = 0;
    const lines: any[] = [];
    for (const h of f.hunks) {
      for (const c of h.changes) {
        const type = c.isInsert ? "add" : c.isDelete ? "del" : "normal";
        if (type === "add") additions++;
        if (type === "del") deletions++;
        const oldNum = c.isDelete ? c.lineNumber : c.isNormal ? (c as any).oldLineNumber : undefined;
        const newNum = c.isInsert ? c.lineNumber : c.isNormal ? (c as any).newLineNumber : undefined;
        lines.push({ type, content: c.content, oldLineNumber: oldNum, newLineNumber: newNum });
      }
    }
    return { oldName: f.oldPath, newName: f.newPath, lines, additions, deletions };
  });
}

/** One-line diff summary ("+12 -3  path"). Sits flush under the tree
 *  connector — no second `⎿`, which `TreeBranch` already owns. */
function summaryOf(file: any): string {
  const counts: string[] = [];
  if (file.additions) counts.push(`+${file.additions}`);
  if (file.deletions) counts.push(`-${file.deletions}`);
  const name = file.newName || file.oldName;
  return [counts.join(" "), name].filter(Boolean).join("  ");
}

export const DiffBlock: FC<{ text: string }> = ({ text }) => {
  const { columns } = useWindowSize();
  const files = convertToDiffFiles((parseDiff as any).parse(stripPreamble(text)));
  // Explicit line-box width derived from the terminal, minus the left indent
  // the surrounding TreeBranch + message indent consume. With a numeric width
  // the background fills the whole bar (left gutter and right edge both
  // controlled → symmetric); width="100%" alone was content-derived and left
  // the right side short.
  const leftOffset = spacing.messageIndent + spacing.resultIndent + glyphs.branch.length + 1;
  const lineWidth = Math.max(20, columns - leftOffset);
  return (
    <DiffPrimitive.Root files={files} width="100%">
      {files.map((file: any, i: number) => (
        <Box key={i} flexDirection="column" width="100%">
          {(file.additions > 0 || file.deletions > 0) && (
            <Text dimColor>{summaryOf(file)}</Text>
          )}
          <DiffPrimitive.Content
            fileIndex={i}
            showLineNumbers={false}
            width="100%"
            renderLine={({ line }) => {
              const lineNum = line.type === "del" ? line.oldLineNumber : line.type === "add" ? line.newLineNumber : line.oldLineNumber;
              const num = String(lineNum ?? "").padStart(lineNumberWidth(file.lines));
              const prefix = line.type === "add" ? "+" : line.type === "del" ? "-" : " ";
              const bg = line.type === "add" ? colors.diff.add : line.type === "del" ? colors.diff.del : undefined;
              return (
                <Box backgroundColor={bg} width={lineWidth}>
                  <Text color={colors.diff.text} wrap="truncate">{`${num} ${prefix} ${line.content}`}</Text>
                </Box>
              );
            }}
          />
        </Box>
      ))}
    </DiffPrimitive.Root>
  );
};
