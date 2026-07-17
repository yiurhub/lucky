import React, { type FC, type ReactNode } from "react";
import { Box, Text } from "ink";
import { colors } from "../../design/tokens.js";

/** CC `PermissionDialog`: a rounded TOP-only border (left/right/bottom hidden)
 *  with a bold title row — the shared frame every permission surface (tool
 *  use, plan, ask) renders inside. `accent` tints the border; defaults to CC's
 *  permission lavender so the whole dialog reads as one affordance. */
export const PermissionDialog: FC<{
  title: string;
  accent?: string;
  children: ReactNode;
}> = ({ title, accent = colors.permission, children }) => (
  <Box
    flexDirection="column"
    marginTop={1}
    borderStyle="round"
    borderColor={accent}
    borderLeft={false}
    borderRight={false}
    borderBottom={false}
  >
    <Box paddingX={1}>
      <Text bold>{title}</Text>
    </Box>
    <Box flexDirection="column" paddingX={1}>
      {children}
    </Box>
  </Box>
);
