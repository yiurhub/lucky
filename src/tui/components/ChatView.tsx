import React from "react";
import { Box, Text } from "ink";
import Spinner from "ink-spinner";
import { LuckyLogo } from "./LuckyLogo.js";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolCall?: { tool: string; args: Record<string, any> };
  toolResult?: any;
}

interface ChatViewProps {
  messages: Message[];
  streaming?: boolean;
  personaName?: string;
}

const LOGO = `
  ██╗     ██╗   ██╗ ██████╗██╗  ██╗██╗   ██╗
  ██║     ██║   ██║██╔════╝██║ ██╔╝╚██╗ ██╔╝
  ██║     ██║   ██║██║     █████╔╝  ╚████╔╝
  ██║     ██║   ██║██║     ██╔═██╗   ╚██╔╝
  ███████╗╚██████╔╝╚██████╗██║  ██╗   ██║
  ╚══════╝ ╚═════╝  ╚═════╝╚═╝  ╚═╝   ╚═╝
`;

export const ChatView: React.FC<ChatViewProps> = ({
  messages,
  streaming,
  personaName,
}) => {
  const showLogo = messages.length === 0;

  return (
    <Box flexDirection="column" paddingLeft={1} paddingRight={1} overflow="hidden">
      {/* LUCKY TUI Logo - shown when no messages */}
      {showLogo && (
        <Box flexDirection="column" marginBottom={1}>
          <LuckyLogo />
          <Box marginTop={1}>
            <Text color="cyan" bold>
              ═══════════════════════════════════════════════════════
            </Text>
          </Box>
          {personaName && (
            <Box>
              <Text color="magenta" bold>
                {"\u25B8"} Role: {personaName}
              </Text>
            </Box>
          )}
          <Box marginTop={1}>
            <Text dimColor>
              Multi-Agent AI {"\u00B7"} E2B Sandbox {"\u00B7"} memfs {"\u00B7"} Anime Personas
            </Text>
          </Box>
        </Box>
      )}

      {/* Messages */}
      {messages.map((msg) => (
        <Box key={msg.id} flexDirection="column" marginY={1}>
          {/* Role header with color */}
          <Box>
            <Text bold color={msg.role === "user" ? "cyan" : "green"}>
              {msg.role === "user" ? "\u25B8 User" : `\u25CF ${personaName || "LUCKY"}`}
            </Text>
            {msg.toolCall && (
              <Text dimColor>
                {" "}[{msg.toolCall.tool}]
              </Text>
            )}
          </Box>

          {/* Message content */}
          <Box marginLeft={2} flexDirection="column">
            <Text>{msg.content}</Text>

            {/* Tool call details */}
            {msg.toolCall && (
              <Box marginTop={1}>
                <Text dimColor>
                  {"\u2514"} args: {JSON.stringify(msg.toolCall.args).slice(0, 100)}
                </Text>
              </Box>
            )}
            {msg.toolResult && (
              <Box>
                <Text dimColor>
                  {"\u2514"} result: {JSON.stringify(msg.toolResult).slice(0, 100)}
                </Text>
              </Box>
            )}
          </Box>
        </Box>
      ))}

      {/* Streaming indicator with spinner animation */}
      {streaming && (
        <Box marginLeft={2} marginY={1}>
          <Spinner type="dots" />
          <Text color="yellow"> thinking...</Text>
        </Box>
      )}

      {/* Footer divider when messages shown */}
      {messages.length > 0 && (
        <Box marginTop={1}>
          <Text color="cyan" dimColor>
            {"\u2500".repeat(60)}
          </Text>
        </Box>
      )}
    </Box>
  );
};
