import React, { type FC } from "react";
import { Box } from "ink";
import { Logo } from "./logo.js";
import { spacing } from "@/tui/design/tokens.js";

/** Empty-state welcome — the big logo wordmark is the top element of an empty
 *  thread; persona/model/cwd also live in the status bar, so nothing else is
 *  repeated. The input's footer hint covers shortcuts. */
export const Welcome: FC<{ modelName?: string }> = ({ modelName }) => (
  <Box flexDirection="column" marginBottom={spacing.sectionGap}>
    <Logo modelName={modelName} />
  </Box>
);
