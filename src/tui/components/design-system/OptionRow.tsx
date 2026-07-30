import React, { type FC } from "react";
import { Box, Text } from "ink";
import { colors, glyphs } from "@/tui/design/tokens.js";

/** A single keyboard-list row: optional `[n]` badge + a label. `active` shows
 *  the ▶ marker and paints brand colour; `selected` (multi-select) shows ✓ in
 *  the ok colour. The one visual primitive every navigable list renders
 *  through, so the ask picker and the tool-approval view read identically. */
export const OptionRow: FC<{
  label: string;
  index?: number;
  active?: boolean;
  selected?: boolean;
  badge?: boolean;
}> = ({ label, index, active, selected, badge = true }) => (
  <Box>
    {badge && index !== undefined && <Text dimColor>[{index + 1}] </Text>}
    <Text color={active ? colors.brand : undefined}>
      {active ? `${glyphs.select} ` : selected ? `${glyphs.ok} ` : ""}
      {label}
    </Text>
  </Box>
);
