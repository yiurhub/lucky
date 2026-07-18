import React, { type FC } from "react";
import { Box, Text } from "ink";
import { useAuiState } from "@assistant-ui/react-ink";
import type { ThreadMessage } from "@assistant-ui/react-ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";
import { colors, spacing } from "../design/tokens.js";
import { ToolCallCard } from "./ToolCallCard.js";
import { ThinkingBlock } from "./ThinkingBlock.js";

/** CC CompactBoundaryMessage.tsx:10 verbatim. Single dim line with the
 *  ✻ glyph and the transcript-mode shortcut hint. The summary itself is
 *  only visible in transcript mode (isVisibleInTranscriptOnly); the
 *  boundary line is the only thing visible in the main scrollback. */
const CompactionBanner: FC<{ summary: string; before?: number; after?: number }> = ({ summary, before, after }) => {
  return (
    <Box marginBottom={spacing.sectionGap}>
      <Text dimColor>✻ Conversation compacted (ctrl+o for history)</Text>
    </Box>
  );
};
/** Split a flat parts array into one group per AI reply, using the
 *  message_start boundary indices the adapter carries in metadata. User
 *  messages and single-reply turns collapse to a single group. */
function splitGroups(parts: any[], bounds: number[]): any[][] {
  if (!bounds.length) return [parts];
  const out: any[][] = [];
  let start = 0;
  for (const b of bounds) {
    if (b > start) out.push(parts.slice(start, b));
    start = b;
  }
  if (start < parts.length) out.push(parts.slice(start));
  return out.length ? out : [parts];
}

/** One reply group, verbatim CC layout (AssistantTextMessage.tsx:230-265 +
 *  UserPromptMessage.tsx:76). Assistant: BLACK_CIRCLE in a minWidth=2
 *  gutter via NoSelect fromLeftEdge (no marginLeft — the dot IS the
 *  gutter). User: backgroundColor=userMessageBackground, paddingRight=1,
 *  no marginLeft (full-width, CC UserPromptMessage.tsx:76). Role is
 *  conveyed by layout, never a word label; streaming bubbles carry no
 *  cursor glyph. */
const BubbleGroup: FC<{
  parts: any[];
  isUser: boolean;
  streaming: boolean;
}> = ({ parts, isUser, streaming }) => {
  const content = parts.map((part, i) => {
    const live = streaming && i === parts.length - 1;
    if (part.type === "text") {
      if (isUser) return <Text key={i}>{part.text}</Text>;
      return <MarkdownText key={i} text={part.text} />;
    }
    if (part.type === "reasoning") {
      return <ThinkingBlock key={i} text={(part as any).text} streaming={live} />;
    }
    if (part.type === "tool-call") {
      return <ToolCallCard key={i} part={part} />;
    }
    return null;
  });

  // CC UserPromptMessage.tsx:76 — full width, backgroundColor, no marginLeft
  if (isUser) {
    return (
      <Box flexDirection="column" backgroundColor={colors.userMessageBackground} paddingRight={1}>
        {content}
      </Box>
    );
  }
  // CC AssistantTextMessage.tsx:230-265 — BLACK_CIRCLE in minWidth=2 gutter,
  // no marginLeft (the dot IS the gutter, not margin)
  return (
    <Box alignItems="flex-start" flexDirection="row" justifyContent="space-between" width="100%">
      <Box flexDirection="row">
        <Box minWidth={2}>
          <Text color={colors.text}>⏺</Text>
        </Box>
        <Box flexDirection="column">
          {content}
        </Box>
      </Box>
    </Box>
  );
};

/** CC parity: system prompt is NOT rendered in the main message list (CC
 *  normalizes it away in normalizeMessagesForAPI). It's only visible in
 *  the context visualization (/context command). For Lucky's TUI we show
 *  a dim one-line indicator so the user knows the system prompt exists
 *  without polluting the message list. */
const SystemPromptBanner: FC<{ preview: string; length: number; id?: string }> = ({ preview, length, id }) => {
  return (
    <Box marginBottom={spacing.sectionGap}>
      <Text dimColor>· System prompt ({length.toLocaleString()} chars)</Text>
    </Box>
  );
};

/** Renders a thread message as one or more reply bubbles. AI turns split
 *  into a bubble per message_start (each ReAct step reads as its own
 *  block). No word labels — role is conveyed by glyph/motion only. */
export const MessageLine: FC = () => {
  const message = useAuiState<ThreadMessage>((s) => s.message);

  const compaction = (message as any).metadata?.custom?.compaction as
    | { summary?: string; before?: number; after?: number }
    | undefined;
  const systemPrompt = (message as any).metadata?.custom?.systemPrompt as
    | { preview?: string; length?: number; id?: string } | undefined;
  const isUser = message.role === "user";
  const streaming = (message as any).status?.type === "running";
  const bounds: number[] = (message as any).metadata?.custom?.bubbleBounds ?? [];

  if (compaction) {
    return <CompactionBanner summary={compaction.summary ?? ""} before={compaction.before} after={compaction.after} />;
  }
  if (systemPrompt) {
    const sp = systemPrompt as { preview?: string; length?: number; id?: string };
    return <SystemPromptBanner preview={sp.preview ?? ""} length={sp.length ?? 0} id={sp.id} />;
  }

  const groups = splitGroups([...message.content], bounds);

  return (
    <Box marginBottom={spacing.sectionGap} flexDirection="column">
      {groups.map((g, i) => (
        <BubbleGroup key={i} parts={g} isUser={isUser} streaming={streaming} />
      ))}
    </Box>
  );
};
