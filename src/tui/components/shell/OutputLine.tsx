/** CC `components/shell/OutputLine.tsx` + `utils/terminal.ts` verbatim port.
 *  Wraps command/error output to terminal width and folds it after a few
 *  lines, appending a dim "… +N lines (ctrl+o to <expandLabel>)" hint until
 *  the global expand toggle (useExpandShellOutput) unfolds it.
 *
 *  lucky's <Ansi> is a no-op passthrough (chalk is shimmed to identity), so
 *  ANSI escapes are stripped here — stock Ink would otherwise render the raw
 *  escape bytes as visible garbage. */
import React, { useMemo } from "react";
import { useWindowSize } from "ink";
import { Box, Text, stringWidth, sliceAnsi } from "@/tui/components/design-system/ink.js";
import { MessageResponse } from "@/tui/components/MessageResponse.js";
import { useExpandShellOutput } from "@/tui/stores/expand-store.js";

// MessageResponse prefix "  ⎿  " (5) + the tool-result column reduction.
const PADDING_TO_PREVENT_OVERFLOW = 10;

/** Strip CSI/OSC escape sequences. lucky renders plain text, so colour codes
 *  from coloured command output (ls --color, rg --color) must be removed. */
function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}

/** CC `utils/terminal.ts:wrapText` — wraps each line to `wrapWidth` visible
 *  columns (ANSI/CJK-aware via stringWidth + sliceAnsi) and returns the first
 *  `maxLines` wrapped lines plus how many were folded. A lone remaining line
 *  is shown inline rather than as "… +1 line". */
function fold(
  content: string,
  wrapWidth: number,
  maxLines: number,
): { aboveTheFold: string; remainingLines: number } {
  const lines = content.split("\n");
  const wrapped: string[] = [];
  for (const line of lines) {
    const w = stringWidth(line);
    if (w <= wrapWidth) {
      wrapped.push(line.trimEnd());
    } else {
      let pos = 0;
      while (pos < w) {
        wrapped.push(sliceAnsi(line, pos, pos + wrapWidth).trimEnd());
        pos += wrapWidth;
      }
    }
  }
  const remaining = wrapped.length - maxLines;
  if (remaining === 1) {
    return { aboveTheFold: wrapped.slice(0, maxLines + 1).join("\n").trimEnd(), remainingLines: 0 };
  }
  return {
    aboveTheFold: wrapped.slice(0, maxLines).join("\n").trimEnd(),
    remainingLines: Math.max(0, remaining),
  };
}

/** CC `renderTruncatedContent` — wraps + folds; huge outputs are pre-truncated
 *  before the O(n) wrap so a 64 MB dump can't stall the render. */
function renderTruncated(
  content: string,
  terminalWidth: number,
  maxLines: number,
): { body: string; remaining: number } {
  const trimmed = content.trimEnd();
  if (!trimmed) return { body: "", remaining: 0 };
  const wrapWidth = Math.max(terminalWidth - PADDING_TO_PREVENT_OVERFLOW, 10);
  const maxChars = maxLines * wrapWidth * 4;
  const pre = trimmed.length > maxChars ? trimmed.slice(0, maxChars) : trimmed;
  const { aboveTheFold, remainingLines } = fold(pre, wrapWidth, maxLines);
  const estimated =
    pre.length < trimmed.length
      ? Math.max(remainingLines, Math.ceil(trimmed.length / wrapWidth) - maxLines)
      : remainingLines;
  return { body: aboveTheFold, remaining: Math.max(0, estimated) };
}

/** Renders `content` folded to `maxLines` (3 for shell output, 10 for errors),
 *  tinted red when `isError`. ctrl+o unfolds the whole body and drops the hint. */
export function OutputLine({
  content,
  isError = false,
  maxLines = 3,
  expandLabel = "to expand",
}: {
  content: string;
  isError?: boolean;
  maxLines?: number;
  expandLabel?: string;
}): React.ReactElement {
  const { columns } = useWindowSize();
  const expanded = useExpandShellOutput();
  const color = isError ? "error" : undefined;

  const { body, remaining } = useMemo(() => {
    const clean = stripAnsi(content);
    if (expanded) return { body: clean, remaining: 0 };
    return renderTruncated(clean, columns ?? 80, maxLines);
  }, [content, columns, expanded, maxLines]);

  return (
    <MessageResponse>
      <Box flexDirection="column">
        <Text color={color}>{body}</Text>
        {remaining > 0 && (
          <Text dimColor>
            … +{remaining} {remaining === 1 ? "line" : "lines"} (ctrl+o {expandLabel})
          </Text>
        )}
      </Box>
    </MessageResponse>
  );
}
