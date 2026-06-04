import React, { useState, useEffect, useMemo, useRef, type FC } from "react";
import { Box, Text, useInput } from "ink";
import {
  AssistantRuntimeProvider,
  useLocalRuntime,
  useAuiState,
  useAui,
  ThreadPrimitive,
  ComposerPrimitive,
  LoadingPrimitive,
  DiffPrimitive,
  type ChatModelAdapter,
  type ThreadMessageLike,
  type ThreadMessage,
} from "@assistant-ui/react-ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";
import { createChatModelAdapter } from "../adapters/chat-model-adapter.js";
import { useCommandHandler } from "../hooks/use-command-handler.js";
import { useSession } from "@/hooks/useSession.js";
import { getActivePersona } from "@/services/persona.js";
import { toolMeta } from "@/agents/tools.js";
import { loadConfig, onConfigChange, getLuckyDir } from "@/config/index.js";
import { bus, EVENTS } from "@/services/events.js";
import { Logo } from "@/tui/components/logo.js";
import parseDiff from "gitdiff-parser";
import { MultilineInput } from "ink-prompt";
import { existsSync, readFileSync, appendFileSync, mkdirSync } from "fs";
import { join } from "path";

// ---- Constants ----

const MESSAGE_WINDOW = 10;
const FOLD_MAX = 20;

const SUGGESTIONS = [
  "/help", "/persona list", "/memory list", "/task list",
  "/file list", "/model", "/new", "/session",
];

// ---- LangChain → ThreadMessageLike ----

function textOf(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return String(c || "");
}

/** Handles both raw JSON (m.id[2]) and LangChain objects (m._getType). */
function langChainToThreadLike(raw: any[]): ThreadMessageLike[] {
  const out: ThreadMessageLike[] = [];
  for (let i = 0; i < raw.length; i++) {
    const m = raw[i];
    // Detect format: LangChain object uses _getType(), raw JSON uses m.id[2]
    const isObject = typeof m._getType === "function";
    const type = isObject ? m._getType() : (m?.id?.[2] as string);
    const content = isObject ? m.content : (m?.kwargs?.content || "");
    const toolCalls = isObject ? (m.tool_calls || []) : (m?.kwargs?.tool_calls || []);
    if (!type) continue;

    if (type === "human" || type === "HumanMessage") {
      out.push({ role: "user", content: [{ type: "text", text: textOf(content) }] });
    } else if (type === "ai" || type === "AIMessage") {
      const txt = textOf(content);
      // Extract reasoning/thinking blocks from content array
      const reasoning: string[] = [];
      if (Array.isArray(content)) {
        for (const b of content) {
          if ((b as any).thinking) reasoning.push((b as any).thinking as string);
          if ((b as any).type === "reasoning" && (b as any).text) reasoning.push((b as any).text as string);
        }
      }
      const tcs = toolCalls.map((tc: any) => ({
        type: "tool-call" as const, toolCallId: tc.id || crypto.randomUUID(),
        toolName: tc.name, args: tc.args || {},
        argsText: typeof tc.args === "string" ? tc.args : JSON.stringify(tc.args || {}),
      }));
      let j = i + 1;
      while (j < raw.length) {
        const nm = raw[j];
        const nt = isObject ? nm._getType?.() : nm?.id?.[2];
        if (nt !== "tool" && nt !== "ToolMessage") break;
        const nc = isObject ? nm.content : (nm?.kwargs?.content || "");
        const idx = Math.min(j - i - 1, tcs.length - 1);
        if (idx >= 0) (tcs[idx] as any).result = textOf(nc);
        j++;
      }
      const parts: any[] = [];
      if (reasoning.length > 0) parts.push({ type: "reasoning", text: reasoning.join("\n") });
      for (const tc of tcs) parts.push(tc);
      if (txt) parts.push({ type: "text", text: txt });
      out.push({ role: "assistant", content: parts, status: { type: "complete", reason: "stop" } as const });
      i = j - 1;
    }
  }
  return out;
}

// ---- FoldResult ----

const FoldResult: FC<{ text: string }> = ({ text }) => {
  const lines = text.split("\n");
  if (lines.length <= FOLD_MAX) return <MarkdownText text={text} />;

  const file = { lines: lines.map((content): any => ({ type: "normal" as const, content })), additions: 0, deletions: 0 };
  return (
    <DiffPrimitive.Root files={[file]} width="100%">
      <DiffPrimitive.Content
        fileIndex={0}
        showLineNumbers={false}
        maxLines={FOLD_MAX}
        renderLine={({ line }) => (
          <Box width="100%"><Text dimColor>{line.content}</Text></Box>
        )}
        renderFold={({ region }) => (
          <Box><Text dimColor>│ ... ({region.hiddenCount} more lines)</Text></Box>
        )}
      />
    </DiffPrimitive.Root>
  );
};

// ---- Diff ----

function convertToDiffFiles(parsed: any): any[] {
  return parsed.map((f: any) => {
    let additions = 0;
    let deletions = 0;
    const lines: any[] = [];
    for (const h of f.hunks) {
      for (const c of h.changes) {
        const type = c.isInsert ? "add" : c.isDelete ? "del" : "normal";
        if (type === "add") additions++;
        if (type === "del") deletions++;
        const oldNum = c.isDelete ? c.lineNumber : c.isNormal ? (c as any).oldLineNumber : undefined;
        const newNum = c.isInsert ? c.lineNumber : c.isNormal ? (c as any).newLineNumber : undefined;
        lines.push({ type, content: c.content, oldLineNumber: oldNum, newLineNumber: newNum });
      }
    }
    return { oldName: f.oldPath, newName: f.newPath, lines, additions, deletions };
  });
}

const DiffBlock: FC<{ text: string }> = ({ text }) => {
  const files = convertToDiffFiles((parseDiff as any).parse(text));
  return (
    <DiffPrimitive.Root files={files} width="100%">
      {files.map((file: any, i: number) =>
        <Box key={i} flexDirection="column" width="100%">
          {(file.additions > 0 || file.deletions > 0) && (
            <Box>
              <Text dimColor>{"⎿"}</Text>
              <Box marginLeft={1}>
                <Text dimColor>
                  {[file.additions ? `Added ${file.additions} line` : "", file.deletions ? `removed ${file.deletions} line` : ""].filter(Boolean).join(" ")}
                </Text>
              </Box>
            </Box>
          )}
          <DiffPrimitive.Content
            fileIndex={i}
            showLineNumbers
            width="100%"
            renderLine={({ line }) => {
              const lineNum = line.type === "del" ? line.oldLineNumber : line.type === "add" ? line.newLineNumber : line.oldLineNumber;
              const num = String(lineNum ?? "").padStart(4);
              const prefix = line.type === "add" ? "+" : line.type === "del" ? "-" : " ";
              const bg = line.type === "add" ? "#326135" : line.type === "del" ? "#782e36" : undefined;
              return (
                <Box backgroundColor={bg} width="100%">
                  <Text color="whiteBright">{`${num} ${prefix}  ${line.content}`}</Text>
                </Box>
              );
            }}
          />
        </Box>,
      )}
    </DiffPrimitive.Root>
  );
};

// ---- Message input + Command suggestions ----

const InputArea: FC<{ sessionId: string }> = ({ sessionId }) => {
  const aui = useAui();
  const storeText = useAuiState((s) => s.composer.text);
  const [sel, setSel] = useState(0);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);

  useEffect(() => {
    try {
      const path = join(getLuckyDir(), "sessions", sessionId, "history.jsonl");
      if (existsSync(path)) {
        const raw = readFileSync(path, "utf-8");
        const inputs = raw.split("\n").filter(Boolean).map((l: string) => {
          try { return JSON.parse(l).input; } catch { return l; }
        }).reverse();
        setHistory(inputs.filter((x: string) => x));
      }
    } catch {}
  }, [sessionId]);

  const showCommands = storeText.startsWith("/");
  const query = showCommands ? storeText.slice(1).toLowerCase() : "";
  const matches = showCommands ? SUGGESTIONS.filter((s) => s.toLowerCase().includes(query)) : [];
  const idx = Math.min(sel, Math.max(0, matches.length - 1));
  const commandActive = matches.length > 0;

  useInput(
    (_, key) => {
      if (commandActive) {
        if (key.upArrow) setSel((s) => Math.max(0, s - 1));
        else if (key.downArrow) setSel((s) => Math.min(matches.length - 1, s + 1));
        else if (key.tab) aui.composer().setText(matches[idx]);
        else if (key.return) {
          submittingRef.current = true;
          aui.composer().setText(matches[idx]);
          aui.composer().send();
          setTimeout(() => { submittingRef.current = false; }, 0);
        }
        return;
      }
      if (!key.upArrow && !key.downArrow) return;
      if (history.length === 0) return;
      let nextIdx: number;
      if (key.upArrow) nextIdx = Math.min(histIdx + 1, history.length - 1);
      else nextIdx = Math.max(histIdx - 1, -1);
      setHistIdx(nextIdx);
      aui.composer().setText(nextIdx >= 0 ? history[nextIdx] : "");
    },
    { isActive: true },
  );

  const submittingRef = useRef(false);

  const handleChange = (v: string) => {
    if (submittingRef.current) return;
    aui.composer().setText(v);
  };

  const handleSubmit = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    submittingRef.current = true;
    if (!trimmed.startsWith("/")) {
      setHistory((h) => [trimmed, ...h.filter((x) => x !== trimmed)].slice(0, 100));
      try {
        const dir = join(getLuckyDir(), "sessions", sessionId);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        appendFileSync(join(dir, "history.jsonl"), JSON.stringify({ input: trimmed, timestamp: Date.now() }) + "\n");
      } catch {}
    }
    setHistIdx(-1);
    aui.composer().setText(trimmed);
    aui.composer().send();
    setTimeout(() => { submittingRef.current = false; }, 0);
  };

  const ignoreInput = (_input: string, key: any) => {
    return commandActive ? (key.upArrow || key.downArrow || key.tab || key.return) : (history.length > 0 && (key.upArrow || key.downArrow));
  };

  return (
    <ComposerPrimitive.Root>
      <Box flexDirection="column">
        <Box
          borderStyle="single"
          borderLeft={false}
          borderRight={false}
          borderDimColor
          flexDirection="row"
          paddingLeft={1}
          paddingRight={1}
          width="100%"
        >
          <Text color="whiteBright">{"❯"}</Text>
          <Box paddingLeft={1} paddingRight={1} width="100%">
            <MultilineInput
              value={storeText}
              onChange={handleChange}
              onSubmit={handleSubmit}
              ignoreInput={ignoreInput}
              showCursor
              placeholder="Type message (Enter=send, Shift+Enter=newline) or / for commands..."
              maxHeight={15}
              pasteThreshold={200}
              formatPastePlaceholder={(n: number) => `[Pasted block #${n}]`}
            />
          </Box>
        </Box>

        {matches.length > 0 && (
          <Box flexDirection="column" paddingLeft={2} paddingRight={2}>
            {matches.map((cmd, i) => (
              <Box key={cmd} paddingX={1}>
                <Text color={i === idx ? "cyan" : "dim"} inverse={i === idx}>
                  {cmd}
                </Text>
              </Box>
            ))}
          </Box>
        )}
      </Box>
    </ComposerPrimitive.Root>
  );
};

// ---- Message ----

const MessageLine: FC<{ personaName: string }> = ({ personaName }) => {
  const message = useAuiState<ThreadMessage>((s) => s.message);

  return (
    <Box marginBottom={1} flexDirection="column">
      <Box>
        <Text bold color={message.role === "user" ? "cyan" : "green"}>
          {message.role === "user" ? "You" : personaName}
        </Text>
      </Box>
      <Box marginLeft={2} marginRight={2} flexDirection="column">
        {message.content.map((part, i) => {
          if (part.type === "text") return message.role === "user" ? (
            <Box key={i} backgroundColor="blackBright">
              <Text color="whiteBright">{part.text}</Text>
            </Box>
          ) : (
            <MarkdownText key={i} text={part.text} />
          );
          if (part.type === "reasoning") return (
            <Box key={i} marginY={1}><Text dimColor>{"▸ "}{(part as any).text}</Text></Box>
          );
          if (part.type === "tool-call") {
            const p = part as any;
            const meta = toolMeta[p.toolName];
            const done = p.result !== undefined;

            let argLabel = "";
            if (meta?.displayKeys) {
              const rawArgs: any = p.args;
              const inner = rawArgs?.input;
              let parsed: any = null;
              if (typeof inner === "string") {
                try { parsed = JSON.parse(inner); } catch {}
              } else if (inner && typeof inner === "object") {
                parsed = inner;
              }
              if (!parsed && p.argsText) {
                try { parsed = JSON.parse(p.argsText); } catch {}
              }
              if (parsed) {
                argLabel = meta.displayKeys
                  .map((k: string) => String(parsed[k] ?? ""))
                  .filter(Boolean)
                  .join(" ");
              }
            }

            return (
              <Box key={i} flexDirection="column">
                <Box>
                  <Text dimColor>{"⎿ "}</Text>
                  <Text bold color="yellow">{"● "}{p.toolName}</Text>
                  {argLabel && <Text dimColor> ({argLabel})</Text>}
                  <Text dimColor> [{done ? (p.isError ? "error" : "done") : "running..."}]</Text>
                </Box>
                {done && (
                  <Box marginLeft={2} marginRight={2}>
                    {p.isError ? (
                      <Text color="red">{String(p.result)}</Text>
                    ) : meta?.showDiff ? (
                      <DiffBlock text={String(p.result)} />
                    ) : (
                      <FoldResult text={String(p.result)} />
                    )}
                  </Box>
                )}
              </Box>
            );
          }
          return null;
        })}
      </Box>
    </Box>
  );
};

// ---- Status bar ----

const StatusLine: FC<{
  sessionId: string;
  personaName: string;
  modelName: string;
  sandboxStatus: string;
  namespaceDir: string;
}> = ({ sessionId, personaName, modelName, sandboxStatus, namespaceDir }) => {
  const shortNs = namespaceDir.replace(/\\/g, "/").split("/").pop() || "";
  return (
    <Box borderStyle="round" paddingLeft={1} paddingRight={1} flexDirection="column">
      <Box>
        <Text color="cyan">sid:{sessionId}</Text>
        {personaName && (<><Text dimColor> {"│"} </Text><Text color="yellow">{personaName}</Text></>)}
        <Text dimColor> {"│"} </Text>
        <Text color="green">{sandboxStatus} sandbox</Text>
        {shortNs && (<><Text dimColor> {"│"} </Text><Text dimColor>ns:{shortNs}</Text></>)}
        <Text dimColor> {"│"} </Text>
        <Text dimColor>{modelName}</Text>
      </Box>
    </Box>
  );
};

// ---- App ----

export const AppRefactored: FC<{ initialSession?: string }> = ({ initialSession }) => {
  const { currentSession, switchSession, newSession } = useSession();
  const sessionId = currentSession?.id || 'main';

  const [modelName, setModelName] = useState(() => loadConfig().defaults.model.primary);
  useEffect(() => onConfigChange((c) => setModelName(c.defaults.model.primary)), []);

  const [personaName, setPersona] = useState(() => getActivePersona()?.name);

  useEffect(() => {
    if (!initialSession) return;
    (async () => {
      const { getSession: gs, createSession: cs } = await import("@/services/session.js");
      if (!gs(initialSession)) cs(initialSession);
      switchSession(initialSession);
    })();
  }, []);

  const handleCommand = useCommandHandler({
    sessionId,
    onSwitchSession: switchSession,
    onNewSession: newSession,
    onPersonaChange: setPersona,
  });

  const chatModel: ChatModelAdapter = useMemo(
    () => createChatModelAdapter({ sessionId, onCommand: handleCommand }),
    [sessionId, handleCommand],
  );

  const runtime = useLocalRuntime(chatModel);
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;

  // Load conversation history from checkpoint on mount / session switch
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (let i = 0; i < 30; i++) {
        try {
          const { getAgentState, isAgentInitialized } = await import("@/agents/index.js");
          if (isAgentInitialized()) {
            const st = await getAgentState(sessionId);
            if (!cancelled && st) {
              const msgs = (st.values as any)?.messages;
              if (msgs?.length) {
                runtimeRef.current.thread.reset?.(langChainToThreadLike(msgs));
              }
            }
            return;
          }
        } catch {}
        await new Promise(r => setTimeout(r, 200));
      }
    })();
    return () => { cancelled = true; };
  }, [sessionId]);

  // Listen for cron/task pushed messages — reload from checkpoint
  useEffect(() => {
    const handler = async (payload: { sessionId: string; userMsg: any; assistantMsg: any }) => {
      if (payload.sessionId !== sessionId) return;
      try {
        const { getAgentState } = await import("@/agents/index.js");
        const st = await getAgentState(sessionId);
        const msgs = (st?.values as any)?.messages;
        if (msgs?.length) {
          runtimeRef.current.thread.reset?.(langChainToThreadLike(msgs));
        }
      } catch {}
    };
    bus.on(EVENTS.CRON_RESULT, handler);
    bus.on(EVENTS.TASK_RESULT, handler);
    return () => { bus.off(EVENTS.CRON_RESULT, handler); bus.off(EVENTS.TASK_RESULT, handler); };
  }, [sessionId]);

  // Keyboard shortcuts
  useInput((char, key) => {
    if (key.ctrl && char === "c") process.exit(0);
    if (key.ctrl && char === "n") newSession();
  });

  return (
    <Box flexDirection="column" width="100%">
      <StatusLine
        sessionId={sessionId}
        personaName={personaName}
        modelName={modelName}
        sandboxStatus="●"
        namespaceDir={getLuckyDir()}
      />

      <AssistantRuntimeProvider key={sessionId} runtime={runtime}>
        <ThreadPrimitive.Root>
          <ThreadPrimitive.Empty>
            <Box flexDirection="column" marginBottom={1}>
              <Logo />
              <Box flexDirection="row" marginTop={1}>
                {SUGGESTIONS.map((prompt) => (
                  <ThreadPrimitive.Suggestion key={prompt} prompt={prompt}>
                    <Box paddingX={1}>
                      <Text dimColor>{prompt}</Text>
                    </Box>
                  </ThreadPrimitive.Suggestion>
                ))}
              </Box>
            </Box>
          </ThreadPrimitive.Empty>

          <Box flexDirection="column" marginTop={1}>
            <ThreadPrimitive.Messages windowSize={MESSAGE_WINDOW}>
              {() => <MessageLine personaName={personaName} />}
            </ThreadPrimitive.Messages>
          </Box>

          <LoadingPrimitive.Root>
            <Box marginY={1}>
              <LoadingPrimitive.Spinner variant="dots" />
            </Box>
          </LoadingPrimitive.Root>

          <InputArea sessionId={sessionId} />
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </Box>
  );
};
