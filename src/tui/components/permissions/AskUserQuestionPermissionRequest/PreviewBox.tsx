/** CC `PreviewBox.tsx` verbatim port — bordered monospace box that renders
 *  a focused AskUserQuestion option's markdown preview next to the option
 *  list. Truncates content that exceeds `maxLines` with a "✂ N lines hidden"
 *  divider; pads to `minHeight`. The parent passes `maxLines` based on the
 *  container's available height budget (CC's `AskUserQuestionPermissionRequest`
 *  computes it from the terminal size minus chrome overhead).
 *
 *  Differences from CC (intentional — lucky doesn't have these CC-only
 *  subsystems): no `useSettings` syntax-highlighting gate, no `Suspense +
 *  use(getCliHighlightPromise())` (no cli highlight pipeline), no CC ink
 *  wrapper `Ansi` (lucky uses standard ink `<Text>`), no
 *  `react/compiler-runtime` memoization cache. Markdown is rendered with
 *  lucky's existing `MarkdownText` (`@assistant-ui/react-ink-markdown`),
 *  terminal width comes from ink's `useWindowSize`. */
import React, { useMemo } from "react";
import { Box, Text, sliceAnsi } from "@/tui/components/design-system/ink.js";
import { useWindowSize } from "ink";
import { MarkdownText } from "@/tui/stubs/aui-react-ink-markdown.js";
import { stringWidth } from "@/tui/components/Spinner/stringWidth.js";

const BOX_CHARS = {
  topLeft: "┌",
  topRight: "┐",
  bottomLeft: "└",
  bottomRight: "┘",
  horizontal: "─",
  vertical: "│",
  teeLeft: "├",
  teeRight: "┤",
} as const;

type PreviewBoxProps = {
  /** The preview content to display. Markdown is rendered (code blocks,
   *  inline code, bold/italic, lists) by lucky's MarkdownText. Also supports
   *  plain multi-line text. */
  content: string;
  /** Maximum number of lines to display before truncating. @default 20 */
  maxLines?: number;
  /** Minimum height (in lines) for the preview box. Content is padded if
   *  shorter. */
  minHeight?: number;
  /** Minimum width for the preview box. @default 40 */
  minWidth?: number;
  /** Maximum width available for this box (e.g. the container width). */
  maxWidth?: number;
};

/** Bordered monospace box for displaying preview content. Truncates content
 *  exceeding `maxLines` with a centered "✂ N lines hidden" divider; pads to
 *  `minHeight` when shorter. CC parity; consumer passes `maxLines` derived
 *  from its height budget. */
export function PreviewBox({
  content,
  maxLines,
  minHeight,
  minWidth = 40,
  maxWidth,
}: PreviewBoxProps): React.ReactElement {
  const { columns: terminalWidth } = useWindowSize();
  const effectiveMaxWidth = maxWidth ?? terminalWidth - 4;
  const effectiveMaxLines = maxLines ?? 20;

  const { topBorder, bottomBorder, truncationBar, lines, innerWidth } = useMemo(() => {
    // Split content into lines. CC calls applyMarkdown to get an ANSI string;
    // lucky's MarkdownText renders inline, so we don't pre-process — count
    // raw newlines and let ink's renderer wrap visually.
    const contentLines = content.split("\n");
    const isTruncated = contentLines.length > effectiveMaxLines;
    const truncatedLines = isTruncated
      ? contentLines.slice(0, effectiveMaxLines)
      : contentLines;
    // Padding must respect both the explicit minHeight and the truncation cap
    // (otherwise padding can push past the truncation indicator).
    const effectiveMinHeight = Math.min(minHeight ?? 0, effectiveMaxLines);
    const paddingNeeded = Math.max(
      0,
      effectiveMinHeight - truncatedLines.length - (isTruncated ? 1 : 0),
    );
    const filled = paddingNeeded > 0
      ? [...truncatedLines, ...Array<string>(paddingNeeded).fill("")]
      : truncatedLines;

    const contentWidth = Math.max(minWidth, ...filled.map((line) => stringWidth(line)));
    const boxWidth = Math.min(contentWidth + 4, effectiveMaxWidth);
    const inner = boxWidth - 4;

    const horizontal = BOX_CHARS.horizontal.repeat(boxWidth - 2);
    const top = `${BOX_CHARS.topLeft}${horizontal}${BOX_CHARS.topRight}`;
    const bottom = `${BOX_CHARS.bottomLeft}${horizontal}${BOX_CHARS.bottomRight}`;

    // Truncation bar centered between tees; "✂" is the CC scissors glyph (U+2702).
    const truncation = isTruncated
      ? (() => {
          const hiddenCount = contentLines.length - effectiveMaxLines;
          const label = `${BOX_CHARS.horizontal.repeat(3)} ✂ ${BOX_CHARS.horizontal.repeat(3)} ${hiddenCount} lines hidden `;
          const labelWidth = stringWidth(label);
          const fillWidth = Math.max(0, boxWidth - 2 - labelWidth);
          return `${BOX_CHARS.teeLeft}${label}${BOX_CHARS.horizontal.repeat(fillWidth)}${BOX_CHARS.teeRight}`;
        })()
      : null;

    return {
      topBorder: top,
      bottomBorder: bottom,
      truncationBar: truncation,
      lines: filled,
      innerWidth: inner,
    };
  }, [content, effectiveMaxLines, effectiveMaxWidth, minHeight, minWidth]);

  return (
    <Box flexDirection="column">
      <Text dimColor>{topBorder}</Text>
      {lines.map((line, index) => {
        const lineWidth = stringWidth(line);
        const displayLine = lineWidth > innerWidth ? sliceAnsi(line, 0, innerWidth) : line;
        const padding = " ".repeat(Math.max(0, innerWidth - stringWidth(displayLine)));
        return (
          <Box key={index} flexDirection="row">
            <Text dimColor>{BOX_CHARS.vertical} </Text>
            <MarkdownText text={displayLine} />
            <Text dimColor>{padding} {BOX_CHARS.vertical}</Text>
          </Box>
        );
      })}
      {truncationBar && <Text color="warning">{truncationBar}</Text>}
      <Text dimColor>{bottomBorder}</Text>
    </Box>
  );
}