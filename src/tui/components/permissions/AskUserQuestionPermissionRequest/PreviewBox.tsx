/** Bordered single-pane preview for a question option's `preview` text.
 *  Plain text — no markdown rendering or syntax highlighting (those need
 *  extra deps lucky doesn't ship). Truncates to `maxLines` and pads with
 *  blank rows up to `minHeight` so adjacent questions align visually.
 *  Ported from CC's `PreviewBox.tsx` minus the markdown/ANSI path. */
import React, { useMemo } from "react";
import { Box, Text, useWindowSize } from "ink";
import { colors } from "../../../design/tokens.js";

const TL = "┌";
const TR = "┐";
const BL = "└";
const BR = "┘";
const H = "─";
const V = "│";
const T_LEFT = "├";
const T_RIGHT = "┤";

export function PreviewBox({
  content,
  maxLines = 20,
  minHeight,
  minWidth = 40,
  maxWidth,
}: {
  content: string;
  maxLines?: number;
  minHeight?: number;
  minWidth?: number;
  maxWidth?: number;
}) {
  const { columns } = useWindowSize();
  const cap = maxWidth ?? Math.max(40, columns - 4);

  const lines = useMemo(() => content.split("\n"), [content]);
  const truncated = lines.length > maxLines;
  const shown = truncated ? lines.slice(0, maxLines) : lines;

  const effectiveMinHeight = Math.min(minHeight ?? 0, maxLines);
  const hiddenCount = lines.length - maxLines;
  const truncationRow = truncated ? 1 : 0;
  const pad = Math.max(0, effectiveMinHeight - shown.length - truncationRow);
  const visual: string[] = pad > 0 ? [...shown, ...Array<string>(pad).fill("")] : shown;

  const widest = visual.reduce((m, l) => Math.max(m, [...l].length), minWidth);
  const boxWidth = Math.min(widest + 4, cap);
  const innerWidth = boxWidth - 4;

  const top = `${TL}${H.repeat(boxWidth - 2)}${TR}`;
  const bottom = `${BL}${H.repeat(boxWidth - 2)}${BR}`;
  const truncationBar = truncated
    ? (() => {
        const label = `${H.repeat(3)} ✂ ${H.repeat(3)} ${hiddenCount} lines hidden `;
        const fill = Math.max(0, boxWidth - 2 - label.length);
        return `${T_LEFT}${label}${H.repeat(fill)}${T_RIGHT}`;
      })()
    : null;

  return (
    <Box flexDirection="column">
      <Text dimColor>{top}</Text>
      {visual.map((line, i) => {
        const width = [...line].length;
        const display = width > innerWidth ? [...line].slice(0, innerWidth).join("") : line;
        const padding = " ".repeat(Math.max(0, innerWidth - [...display].length));
        return (
          <Box key={i} flexDirection="row">
            <Text dimColor>
              {V}{" "}
            </Text>
            <Text>{display}</Text>
            <Text dimColor>
              {padding} {V}
            </Text>
          </Box>
        );
      })}
      {truncationBar && <Text color={colors.ccWarning}>{truncationBar}</Text>}
      <Text dimColor>{bottom}</Text>
    </Box>
  );
}
