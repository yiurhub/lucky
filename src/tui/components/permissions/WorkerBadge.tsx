// CC verbatim — compiler artifacts stripped
import * as React from "react";
import { BLACK_CIRCLE } from "./framework.js";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { toInkColor } from "./framework.js";
export type WorkerBadgeProps = {
  name: string;
  color: string;
};

/**
 * Renders a colored badge showing the worker's name for permission prompts.
 * Used to indicate which swarm worker is requesting the permission.
 */
export function WorkerBadge({ name, color }: WorkerBadgeProps): React.ReactElement {
  const inkColor = toInkColor(color);
  return (
    <Box flexDirection="row" gap={1}>
      <Text color={inkColor}>
        {BLACK_CIRCLE} <Text bold>@{name}</Text>
      </Text>
    </Box>
  );
}