import React, { type FC } from "react";
import { Box, Text } from "ink";
import { useAuiState } from "@assistant-ui/react-ink";
import type { ThreadMessage } from "@assistant-ui/react-ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";
import { colors, spacing, glyphs } from "../design/tokens.js";
import { ToolCallCard } from "./ToolCallCard.js";
import { ThinkingBlock } from "./ThinkingBlock.js";

/** CC CompactBoundaryMessage.tsx:10 verbatim. Single dim line with the
 *  ✻ glyph and the transcript-mode shortcut hint. */
const CompactionBanner: FC = () => {
  return (
    <Box marginBottom={spacing.sectionGap}>
      <Text dimColor>✻ Conversation compacted (ctrl+o for history)</Text>
    </Box>
  );
};

/** Single content block — CC renders each block (text, tool_use, tool_result,
 *  thinking) as its OWN independent item with its own layout. No grouping. */
const ContentBlock: FC<{ part: any; isUser: boolean; streaming: boolean; index: number }> = ({ part, isUser, streaming, index }) => {
  const live = streaming && index === 0;

  // Tool calls render via ToolCallCard (which includes its own ● glyph).
  // CC shows the tool call (● ToolName(args)) and then below it the tool
  // result (⎿ ...) as a SEPARATE MessageResponse item — but in our adapter
  // both are collapsed into one tool-call part for streaming purposes; we
  // render the call header here and the ToolCallCard wraps the result below.
  if (part.type === "tool-call") {
    return <ToolCallCard part={part} />;
  }
  if (part.type === "reasoning") {
    return <ThinkingBlock text={part.text} streaming={live} />;
  }
  if (part.type === "text") {
    if (!part.text.trim()) return null; // skip empty whitespace parts entirely
    if (isUser) {
      // CC UserPromptMessage.tsx:76 — full width, backgroundColor, no marginLeft
      return (
        <Box flexDirection="column" backgroundColor={colors.userMessageBackground} paddingRight={1} marginBottom={spacing.sectionGap}>
          <Text>{part.text}</Text>
        </Box>
      );
    }
    // CC AssistantTextMessage.tsx — BLACK_CIRCLE in minWidth=2 gutter, no marginLeft
    return (
      <Box alignItems="flex-start" flexDirection="row" width="100%" marginBottom={spacing.sectionGap}>
        <Box flexDirection="row">
          <Box minWidth={2}>
            <Text>{glyphs.bullet}</Text>
          </Box>
          <Box flexDirection="column">
            <MarkdownText text={part.text} />
          </Box>
        </Box>
      </Box>
    );
  }
  return null;
};

export const MessageLine: FC = () => {
  const message = useAuiState<ThreadMessage>((s) => s.message);

  const compaction = (message as any).metadata?.custom?.compaction;
  if (compaction) return <CompactionBanner />;

  const isUser = message.role === "user";
  const streaming = (message as any).status?.type === "running";

  // Each part is rendered as its own independent block — CC parity: text,
  // tool_use, tool_result are all sibling items in the message list, not
  // grouped. No more `⏺ ●` on the same line.
  return (
    <Box flexDirection="column">
      {message.content.map((part: any, i: number) => (
        <ContentBlock key={i} part={part} isUser={isUser} streaming={streaming} index={i} />
      ))}
    </Box>
  );
};