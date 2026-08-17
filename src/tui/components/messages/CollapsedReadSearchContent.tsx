/** CC `components/messages/CollapsedReadSearchContent.tsx` port — the
 *  collapsed read/search group row. Non-verbose path verbatim:
 *
 *   - Row 1: a 2-wide gutter + the summary text ("Read N files, Searched for
 *     N patterns, Listed N directories") — present tense + ellipsis while any
 *     member tool call is still running, past tense + dim once done; the
 *     "(ctrl+o to expand)" hint only appears on done rows (CC CtrlOToExpand).
 *   - Active groups additionally show the latest-path ⎿ hint under a 5-wide
 *     "  ⎿  " gutter (CC layout: hint wraps inside the right column).
 *
 *  Lucky adapts CC's `verbose` mode: `useExpandShellOutput()` (ctrl+o)
 *  expands the group into its member ToolCallCards. */
import * as React from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { ToolCallCard } from "@/tui/components/ToolCallCard.js";
import { useExpandShellOutput } from "@/tui/stores/expand-store.js";
import { readSearchSummaryText, type CollapsedReadSearch } from "@/tui/utils/collapseReadSearch.js";

export const CollapsedReadSearchContent: React.FC<{ group: CollapsedReadSearch }> = ({ group }) => {
  const expanded = useExpandShellOutput();
  if (expanded) {
    return (
      <Box flexDirection="column">
        {group.parts.map((part: any, i: number) => (
          <ToolCallCard key={i} part={part} />
        ))}
      </Box>
    );
  }
  const active = group.active;
  const text = readSearchSummaryText(group);
  const hint = group.latestDisplayHint;
  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row">
        <Box minWidth={2} />
        <Text dimColor={!active}>
          {text}
          {!active && <Text dimColor> (ctrl+o to expand)</Text>}
        </Text>
      </Box>
      {active && hint !== undefined && (
        <Box flexDirection="row">
          <Box width={5} flexShrink={0}>
            <Text dimColor>{"  ⎿  "}</Text>
          </Box>
          <Box flexDirection="column" flexGrow={1}>
            {hint.split("\n").map((line, i) => (
              <Text key={`hint-${i}`} dimColor>{line}</Text>
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
};
