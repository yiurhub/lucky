import React, { type FC } from "react";
import { Box, Text } from "ink";
import { glyphs, spacing } from "../../design/tokens.js";

/** Indented "⎿ ..." connector — the visual execution-tree line under a tool
 *  call or any nested result block. Replaces the ad-hoc connectors that were
 *  inlined in tool results / diff views. */
export const TreeBranch: FC<{ children: React.ReactNode }> = ({ children }) => (
  <Box marginLeft={spacing.resultIndent}>
    <Text dimColor>{glyphs.branch} </Text>
    <Box flexDirection="column" flexGrow={1} flexShrink={1}>
      {children}
    </Box>
  </Box>
);
