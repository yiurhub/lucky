/** CC `components/CompactSummary.tsx` port — the post-compaction summary
 *  row. `● Summarized conversation` (bold) header with a `⎿` indented body:
 *  "Summarized N messages up to this point" (N = CC
 *  `summarizeMetadata.messagesSummarized`, the count fed to the summariser),
 *  then "(ctrl+o to expand history)". Ctrl+o (CC `app:toggleTranscript`
 *  fallback) drives the expand store; expanded, the FULL summary text is
 *  appended — CC's transcript-mode branch (`isTranscriptMode &&
 *  <MessageResponse><Text>{textContent}</Text></MessageResponse>`).
 *  Lucky's compaction always summarises the middle turns, so direction is
 *  always CC's "up_to". Old checkpoints without a `summarized` stamp fall
 *  back to the pre-compact count. */
import * as React from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { MessageResponse } from "@/tui/components/MessageResponse.js";
import { colors } from "@/tui/design/tokens.js";
import { useExpandShellOutput } from "@/tui/stores/expand-store.js";

export function CompactSummary({ summarized, before, summary }: { summarized?: number; before?: number; summary?: string }): React.ReactNode {
  const expanded = useExpandShellOutput();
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
                Summarized {summarized ?? before ?? 0} messages{" "}up to this point
              </Text>
              <Text dimColor>(ctrl+o to expand history)</Text>
            </Box>
          </MessageResponse>
          {expanded && summary ? (
            <MessageResponse>
              <Text>{summary}</Text>
            </MessageResponse>
          ) : null}
        </Box>
      </Box>
    </Box>
  );
}
