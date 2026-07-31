/** CC `components/messages/AssistantThinkingMessage.tsx` verbatim — collapsed
 *  form: `∴ Thinking` glyph (U+2234) italic dimColor with a "ctrl+o to expand"
 *  hint. CC hides the block outside verbose/transcript; Lucky mirrors the
 *  default collapsed rendering. Streaming adds a trailing ellipsis. */
import * as React from "react";
import { Box, Text } from "./design-system/ink.js";
import { spacing, glyphs } from "@/tui/design/tokens.js";

export const ThinkingBlock: React.FC<{ text: string; streaming: boolean }> = ({
  text,
  streaming,
}) => {
  if (!text) return null;
  return (
    <Box marginTop={spacing.sectionGap}>
      <Text dimColor italic>
        {glyphs.thinkingLabel} Thinking{streaming ? "…" : ""}{" "}
        <Text dimColor>ctrl+o to expand</Text>
      </Text>
    </Box>
  );
};