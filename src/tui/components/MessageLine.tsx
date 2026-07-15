import React, { type FC } from "react";
import { Box, Text } from "ink";
import { useAuiState } from "@assistant-ui/react-ink";
import type { ThreadMessage } from "@assistant-ui/react-ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";
import { roles, spacing } from "../design/tokens.js";
import { ToolCallCard } from "./ToolCallCard.js";
import { ThinkingBlock } from "./ThinkingBlock.js";

/** Dim banner for a context-compaction summary. The summary is reference-only
 *  background for the model; shown in full here since it is token-capped at
 *  compaction time. Counts come from the event / stamped message when present. */
const CompactionBanner: FC<{ summary: string; before?: number; after?: number }> = ({ summary, before, after }) => {
  const head = before != null && after != null
    ? `Context compacted ${before}→${after} messages`
    : "Context compacted";
  return (
    <Box marginLeft={spacing.messageIndent} marginRight={spacing.messageIndent} marginBottom={spacing.sectionGap} flexDirection="column">
      <Text dimColor>⏷ {head}</Text>
      {summary ? <Text dimColor>{summary}</Text> : null}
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

/** One reply bubble. Role is conveyed by a glyph, never a word label:
 *  user input is prefixed by a dim bullet, assistant content flows
 *  label-free. Streaming bubbles have no cursor glyph — the streaming
 *  state is conveyed by the incoming text itself, not a blink marker. */
const BubbleGroup: FC<{
  parts: any[];
  isUser: boolean;
  streaming: boolean;
}> = ({ parts, isUser, streaming }) => (
  <Box marginLeft={spacing.messageIndent} marginRight={spacing.messageIndent} flexDirection="column">
    {parts.map((part, i) => {
      const live = streaming && i === parts.length - 1;
      if (part.type === "text") {
        if (isUser) {
          return (
            <Box key={i}>
              <Text color={roles.user.color}>{roles.user.glyph} </Text>
              <Text dimColor>{part.text}</Text>
            </Box>
          );
        }
        return (
          <Box key={i} flexDirection="column">
            <MarkdownText text={part.text} />
          </Box>
        );
      }
      if (part.type === "reasoning") {
        return <ThinkingBlock key={i} text={(part as any).text} streaming={live} />;
      }
      if (part.type === "tool-call") {
        return <ToolCallCard key={i} part={part} />;
      }
      return null;
    })}
  </Box>
);

/** Renders a thread message as one or more reply bubbles. AI turns split
 *  into a bubble per message_start (each ReAct step reads as its own
 *  block). No word labels — role is conveyed by glyph/motion only. */
export const MessageLine: FC = () => {
  const message = useAuiState<ThreadMessage>((s) => s.message);

  const compaction = (message as any).metadata?.custom?.compaction as
    | { summary?: string; before?: number; after?: number }
    | undefined;
  const isUser = message.role === "user";
  const streaming = (message as any).status?.type === "running";
  const bounds: number[] = (message as any).metadata?.custom?.bubbleBounds ?? [];

  if (compaction) {
    return <CompactionBanner summary={compaction.summary ?? ""} before={compaction.before} after={compaction.after} />;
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
