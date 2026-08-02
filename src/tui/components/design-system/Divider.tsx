/** CC `design-system/Divider.tsx` verbatim port - horizontal divider line.
 *  Renders a `─` line at `width` (default terminal width) minus `padding`,
 *  in `color` (theme token) or dim when no color. Optional centered `title`. */
import * as React from "react";
import { Text } from "@/tui/components/design-system/ink.js";
import { useWindowSize } from "ink";
import stringWidth from "string-width";

type DividerProps = {
  /** Width in chars. Defaults to terminal width. */
  width?: number;
  /** Theme color token. If omitted, the line is dimmed. */
  color?: string;
  /** Line character. @default '─' */
  char?: string;
  /** Subtract from width (e.g. for indentation). @default 0 */
  padding?: number;
  /** Centered title in the line. */
  title?: string;
};

export function Divider({
  width,
  color,
  char = "─",
  padding = 0,
  title,
}: DividerProps): React.ReactElement {
  const { columns } = useWindowSize();
  const effectiveWidth = Math.max(0, (width ?? columns) - padding);
  if (title) {
    const titleWidth = stringWidth(title) + 2;
    const sideWidth = Math.max(0, effectiveWidth - titleWidth);
    const leftWidth = Math.floor(sideWidth / 2);
    const rightWidth = sideWidth - leftWidth;
    return (
      <Text color={color} dimColor={!color}>
        {char.repeat(leftWidth)}{" "}
        <Text dimColor>{title}</Text>{" "}
        {char.repeat(rightWidth)}
      </Text>
    );
  }
  return (
    <Text color={color} dimColor={!color}>
      {char.repeat(effectiveWidth)}
    </Text>
  );
}
