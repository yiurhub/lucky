/** CC `design-system/Divider.tsx` verbatim port — horizontal divider line.
 *  Renders a dim `─` line across the terminal width. */
import * as React from "react";
import { Box, Text, useWindowSize } from "ink";
import stringWidth from "string-width";

type DividerProps = {
  color?: string;
};

export function Divider({ color = "subtle" }: DividerProps): React.ReactElement {
  const { columns } = useWindowSize();
  return (
    <Box flexDirection="column">
      <Text dimColor>{"─".repeat(columns)}</Text>
    </Box>
  );
}