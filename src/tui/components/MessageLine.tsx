import React, { type FC } from "react";
import { Box, Text } from "ink";
import { useAuiState } from "@assistant-ui/react-ink";
import type { ThreadMessage } from "@assistant-ui/react-ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";
import { colors, spacing } from "../design/tokens.js";
import { ToolCallCard } from "./ToolCallCard.js";

export const MessageLine: FC<{ personaName: string }> = ({ personaName }) => {
  const message = useAuiState<ThreadMessage>((s) => s.message);

  const isUser = message.role === "user";

  return (
    <Box marginBottom={spacing.sectionGap} flexDirection="column">
      {/* Role header */}
      <Box>
        <Text bold color={isUser ? colors.role.user : colors.role.assistant}>
          {isUser ? "You" : personaName}
        </Text>
      </Box>

      {/* Content parts */}
      <Box marginLeft={spacing.messageIndent} marginRight={spacing.messageIndent} flexDirection="column">
        {message.content.map((part, i) => {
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
            return (
              <Box key={i} marginBottom={spacing.sectionGap}><Text dimColor>{(part as any).text}</Text></Box>
            );
          }

          if (part.type === "tool-call") {
            return <ToolCallCard key={i} part={part} />;
          }

          return null;
        })}
      </Box>
    </Box>
  );
};
