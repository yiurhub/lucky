import React from "react";
import { Box, Text } from "ink";
import Spinner from "ink-spinner";
// @ts-ignore
import MarkdownIt from "markdown-it";
import { LuckyLogo } from "./LuckyLogo.js";

const md = new MarkdownIt({ html: false, linkify: true });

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

function renderMd(text: string): string {
  try { return md.render(text).replace(/<[^>]*>/g, ""); } catch { return text; }
}

function renderToolOutput(tool: string, args: Record<string, any>, output?: string): React.ReactNode {
  const arg = Object.values(args || {}).join(" ");
  const out = String(output || "");
  const isDiff = out.includes("\n- ") || out.includes("\n+ ");

  return (
    <Box flexDirection="column">
      <Box>
        <Text dimColor>{"\u23BF"}</Text>
        <Box marginLeft={1}>
          <Text bold color="yellow">{"\u25CF"} {tool}</Text>
          <Text dimColor> ({String(arg)})</Text>
        </Box>
      </Box>
      {isDiff ? (
        <Box marginLeft={2} flexDirection="column">
          {out.split("\n").map((ln, j) => (
            <Box key={j}>
              {ln.startsWith("+ ") ? <Text color="green">{ln}</Text>
               : ln.startsWith("- ") ? <Text color="red">{ln}</Text>
               : <Text dimColor>{ln}</Text>}
            </Box>
          ))}
        </Box>
      ) : (
        <Box marginLeft={2}><Text dimColor wrap="truncate">{out}</Text></Box>
      )}
    </Box>
  );
}

export const ChatView: React.FC<ChatViewProps> = ({ messages, streaming, personaName, showThinking }) => {
  const empty = messages.length === 0;
  return (
    <Box flexDirection="column" paddingLeft={1} paddingRight={1}>
      {empty && (
        <Box flexDirection="column" marginBottom={1}>
          <LuckyLogo />
          {personaName && <Box><Text color="magenta" bold>{"\u25B8"} {personaName}</Text></Box>}
        </Box>
      )}
      {messages.map((msg) => (
        <Box key={msg.id} flexDirection="column" marginY={1}>
          <Box>
            <Text bold color={msg.role === "user" ? "cyan" : "green"}>
              {msg.role === "user" ? "\u25B8 User" : `\u25CF ${personaName || "Assistant"}`}
            </Text>
          </Box>
          {msg.thinking && (
            <Box>
              {!msg.content && <Spinner type="dots" />}
              <Text dimColor>{"\u25B8"} {showThinking ? msg.thinking : (!msg.content ? "Thinking..." : "Think Over")}</Text>
            </Box>
          )}
          {msg.toolCalls?.map((tc, i) => (
            renderToolOutput(tc.tool, tc.args, msg.toolResults?.[i]?.output)
          ))}
          {msg.content ? (
            <Box marginLeft={2}><Text>{renderMd(msg.content)}</Text></Box>
          ) : null}
        </Box>
      ))}
      {streaming && (
        <Box marginLeft={2} marginY={1}>
          <Spinner type="dots" />
          <Text color="yellow">...</Text>
        </Box>
      )}
    </Box>
  );
};
