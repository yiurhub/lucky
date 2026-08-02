/** CC `components/CompactSummary.tsx` port - the post-compaction summary
 *  row. `● Summarized conversation` (bold) header with a `⎿` indented body:
 *  "Summarized N messages up to this point" + "(ctrl+o to expand history)".
 *  REPL mode omits the raw summary text (CC shows that only in transcript
 *  mode). The `●` gutter is minWidth=2 so it aligns with the assistant-text
 *  and tool-use dots. */
import * as React from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { MessageResponse } from "@/tui/components/MessageResponse.js";
import { colors } from "@/tui/design/tokens.js";

export function CompactSummary({ before }: { before?: number }): React.ReactNode {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row">
        <Box minWidth={2}>
          <Text color={colors.text}>●</Text>
        </Box>
        <Box flexDirection="column">
          <Text bold>Summarized conversation</Text>
          <MessageResponse>
            <Box flexDirection="column">
              <Text dimColor>
                Summarized {before != null ? `${before} messages ` : ""}up to this point
              </Text>
              <Text dimColor>(ctrl+o to expand history)</Text>
            </Box>
          </MessageResponse>
        </Box>
      </Box>
    </Box>
  );
}
