import React, { type FC } from "react";
import { Box, Text } from "ink";
import { useAuiState } from "@assistant-ui/react-ink";
import type { ThreadMessage } from "@assistant-ui/react-ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";
import { colors, spacing } from "../design/tokens.js";
import { ToolCallCard } from "./ToolCallCard.js";
import { ThinkingBlock } from "./ThinkingBlock.js";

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

/** One reply bubble: an optional persona label (first bubble only) + the
 *  rendered content parts. Only the trailing part is "live" while the message
 *  streams, so a prior reasoning region collapses instead of spinning. */
const BubbleGroup: FC<{
  parts: any[];
  isUser: boolean;
  streaming: boolean;
  showLabel: boolean;
  personaName: string;
}> = ({ parts, isUser, streaming, showLabel, personaName }) => (
  <Box flexDirection="column">
    {!isUser && showLabel && (
      <Box>
        <Text bold color={colors.assistant}>{personaName}</Text>
      </Box>
    )}
    <Box marginLeft={spacing.messageIndent} marginRight={spacing.messageIndent} flexDirection="column">
      {parts.map((part, i) => {
        const live = streaming && i === parts.length - 1;
        if (part.type === "text") {
          if (isUser) {
            return (
              <Box key={i} backgroundColor={colors.pasteBg}>
                <Text color={colors.bright}>{part.text}</Text>
              </Box>
            );
          }
          return <MarkdownText key={i} text={part.text} />;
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
  </Box>
);

/** Renders a thread message as one or more reply bubbles. AI turns split into
 *  a bubble per message_start (each ReAct step reads as its own block); the
 *  persona label shows once on the first bubble. User side keeps its bubble
 *  background and no label. */
export const MessageLine: FC<{ personaName: string }> = ({ personaName }) => {
  const message = useAuiState<ThreadMessage>((s) => s.message);

  const isUser = message.role === "user";
  const streaming = (message as any).status?.type === "running";
  const bounds: number[] = (message as any).metadata?.custom?.bubbleBounds ?? [];
  const groups = splitGroups([...message.content], bounds);

  return (
    <Box marginBottom={spacing.sectionGap} flexDirection="column">
      {groups.map((g, i) => (
        <BubbleGroup
          key={i}
          parts={g}
          isUser={isUser}
          streaming={streaming}
          showLabel={!isUser && i === 0}
          personaName={personaName}
        />
      ))}
    </Box>
  );
};
