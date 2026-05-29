import React from "react";
import {Box, Text} from "ink";
import Spinner from "ink-spinner";
import {LuckyLogo} from "./LuckyLogo.js";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolCalls?: Array<{ tool: string; args: Record<string, any> }>;
  toolResults?: Array<{ output: string }>;
  thinking?: string;
}

interface ChatViewProps {
  messages: Message[];
  streaming?: boolean;
  personaName?: string;
  showThinking?: boolean;
}

export const ChatView: React.FC<ChatViewProps> = ({messages, streaming, personaName, showThinking}) => {
  const empty = messages.length === 0;
  return (
    <Box flexDirection="column" paddingLeft={1} paddingRight={1}>
      {empty && (
        <Box flexDirection="column" marginBottom={1}>
          <LuckyLogo/>
          {personaName && <Box><Text color="magenta" bold>{"\u25B8"} {personaName}</Text></Box>}
        </Box>
      )}
      {messages.map((msg) => (
        <Box flexDirection="column" marginY={1}>
          <Box>
            <Text bold color={msg.role === "user" ? "cyan" : "green"}>
              {msg.role === "user" ? "\u25B8 User" : `\u25CF ${personaName || "Assistant"}`}
            </Text>
          </Box>
          {msg.thinking && (
            <Box>
              {!msg.content && <Spinner type="dots"/> }
              <Text dimColor>{"\u25B8"} {showThinking ? msg.thinking : (!msg.content ? "Thinking..." : "Think Over")}</Text>
            </Box>
          )}
          <Box key={msg.id} flexDirection="column">
            {msg.toolCalls?.map((tc, i) => (
              <Box>
                <Text dimColor>{"\u23BF"}</Text>
                <Box flexDirection="column">
                  <Box key={i} marginLeft={2}>
                    <Text bold color="yellow">{"\u25CF"} {tc.tool}</Text>
                    <Text dimColor> ({Object.values(tc.args || {}).join(" ").slice(0, 60)})</Text>
                  </Box>
                  {msg.toolResults?.map((tr, i) => (
                    <Box key={i} marginLeft={4}>
                      <Text dimColor>{String(tr.output).slice(0, 200)}</Text>
                    </Box>
                  ))}
                </Box>
              </Box>
            ))}
            {msg.content ? (<Box marginLeft={2}><Text>{msg.content}</Text></Box>) : null}
          </Box>
        </Box>
      ))}

      {streaming && (
        <Box marginLeft={2} marginY={1}>
          <Spinner type="dots"/>
          <Text color="yellow">...</Text>
        </Box>
      )}
    </Box>
  );
};
