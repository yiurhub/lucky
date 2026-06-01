import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import Spinner from "ink-spinner";
import { marked } from "marked";
import { markedTerminal } from "marked-terminal";
import parseDiff from "gitdiff-parser";
import { toolMeta } from "@/agents/tools.js";

marked.use(markedTerminal());

const Markdown = React.memo(({ children }: { children: string }) => {
  return <Text>{(marked.parse(children) as string).trim()}</Text>;
});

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
}

const Diff = React.memo(({ text }: { text: string }) => {
  const files: any[] = (parseDiff as any).parse(text);
  return (
    <Box width="100%" flexDirection="column">
      {files.map((file: any, fi: number) => (
        <Box key={fi} width="100%" flexDirection="column">
          <Box>
            <Text dimColor>{"\u23BF"}</Text>
            <Box marginLeft={1}>
              <Text dimColor>{
                (() => {
                  const adds = file.hunks.reduce((s: number, h: any) => s + h.changes.filter((c: any) => c.isInsert).length, 0);
                  const dels = file.hunks.reduce((s: number, h: any) => s + h.changes.filter((c: any) => c.isDelete).length, 0);
                  return [adds ? `Added ${adds} line` : "", dels ? `removed ${dels} line` : ""].filter(Boolean).join(" ");
                })()
              }</Text>
            </Box>
          </Box>
          {file.hunks.map((hunk: any, hi: number) => (
            <Box key={hi} width="100%" flexDirection="column">
              {hunk.changes.map((change: any, ci: number) => {
                const num = String(change.isDelete ? (change.oldLineNumber ?? change.lineNumber) : (change.newLineNumber ?? change.lineNumber)).padStart(4);
                const prefix = change.isInsert ? "+" : change.isDelete ? "-" : " ";
                const bg = change.isInsert ? "#326135" : change.isDelete ? "#782e36" : undefined;
                const text = `${num} ${prefix}  ${change.content}`;
                return (
                  <Box key={ci} width="100%" backgroundColor={bg}>
                    <Text color="whiteBright">{text}</Text>
                  </Box>
                );
              })}
            </Box>
          ))}
        </Box>
      ))}
    </Box>
  );
});

const MAX_OUTPUT_LINES = 10;

const ToolOutput: React.FC<{
  tool: string;
  args: Record<string, any>;
  output?: string;
}> = ({ tool, args, output }) => {
  const [expanded, setExpanded] = useState(false);
  useInput((inputChar, key) => {
    if (key.ctrl && inputChar === "e") { setExpanded((e) => !e); }
  });
  const out = String(output || "");
  const meta = toolMeta[tool];

  let params: Record<string, any> = {};
  if (args?.input && typeof args.input === "string") {
    try { params = JSON.parse(args.input); } catch { params = args; }
  } else {
    params = args || {};
  }

  const argLabel = meta?.displayKeys
    ?.map((k) => (k in params ? String(params[k]) : ""))
    .filter(Boolean)
    .join(" ") || Object.values(params).join(" ");

  const lines = out.split("\n");
  const needTruncate = !meta?.showDiff && !expanded && lines.length > MAX_OUTPUT_LINES;
  const displayText = needTruncate
    ? lines.slice(0, MAX_OUTPUT_LINES).join("\n") + `\n... (${lines.length - MAX_OUTPUT_LINES} more lines)`
    : out;

  const body = meta?.showDiff ? <Diff text={out} /> : <Markdown>{displayText}</Markdown>;

  return (
    <Box flexDirection="column">
      <Box>
        <Text dimColor>{"\u23BF"}</Text>
        <Box marginLeft={1}>
          <Text bold color="yellow">{"\u25CF"} {tool}</Text>
          <Text dimColor> ({argLabel})</Text>
        </Box>
      </Box>
      <Box marginLeft={2}>{body}</Box>
      {needTruncate && (
        <Box marginLeft={2}>
          <Text dimColor>{"\u2502"} Press Ctrl+E to expand ({lines.length} lines total)</Text>
        </Box>
      )}
    </Box>
  );
};

export const ChatView: React.FC<ChatViewProps> = React.memo(({ messages, streaming, personaName }) => {
  const [showThinking, setShowThinking] = useState(false);
  useInput((inputChar, key) => {
    if (key.ctrl && inputChar === "e") { setShowThinking(s => !s); }
  });
  return (
    <Box flexDirection="column" paddingLeft={1} paddingRight={1}>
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
              <Box marginLeft={2}>
                <Text dimColor>{"\u25B8"} {showThinking ? msg.thinking : (!msg.content ? "Thinking..." : "Think End")}</Text>
              </Box>
            </Box>
          )}
          {msg.toolCalls?.map((tc, i) => (
            <ToolOutput key={i} tool={tc.tool} args={tc.args} output={msg.toolResults?.[i]?.output} />
          ))}
          {msg.content ? (
            <Box marginTop={1} marginLeft={2}><Markdown>{msg.content}</Markdown></Box>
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
});
