import React, { type FC } from "react";
import { Box, Text } from "ink";

/** CC `MessageResponse` verbatim: the `  ⎿  ` bracket prefix that wraps all
 *  tool results. Layout matches CC exactly — dim prefix on the left
 *  (flexShrink=0), content on the right (flexShrink=1, flexGrow=1). */
export const TreeBranch: FC<{ children: React.ReactNode }> = ({ children }) => (
  <Box flexDirection="row">
    <Text dimColor>{"  "}⎿  </Text>
    <Box flexDirection="column" flexGrow={1} flexShrink={1}>
      {children}
    </Box>
  </Box>
);
