import React, { type FC } from "react";
import { Box, Text } from "ink";
import { colors, spacing } from "@/tui/design/tokens.js";

/** Footer card for the `subagent` tool call. Sub-agent shares the parent's
 *  session, so its full conversation (text + tool calls) appears inline in
 *  the parent's message list. This card just labels the boundary and shows
 *  a brief result summary; the sub-agent's own tool calls render as siblings
 *  in the thread. Indentation is handled by the assistant-ui ThreadMessage
 *  indentation, not here. */
export const SubAgentCard: FC<{ toolCallId: string; done?: boolean; summary?: string }> = ({ done, summary }) => {
  if (!done) {
    return (
      <Box marginY={spacing.sectionGap} marginLeft={2}>
        <Text dimColor>sub-agent running…</Text>
      </Box>
    );
  }
  return (
    <Box flexDirection="column" marginY={spacing.sectionGap} marginLeft={2}>
      <Text dimColor>sub-agent finished</Text>
      {summary && (
        <Box marginLeft={2}>
          <Text color={colors.muted}>{summary.slice(0, 600)}{summary.length > 600 ? "…" : ""}</Text>
        </Box>
      )}
    </Box>
  );
};
