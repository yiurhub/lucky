import React, { useState, useEffect, useMemo, useRef, useCallback, type FC } from "react";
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
import { getMsgType } from "@/agents/nodes.js";
import { getActivePersona } from "@/services/persona.js";
import { toolMeta } from "@/agents/tools.js";
import { loadConfig, onConfigChange, getLuckyDir } from "@/config/index.js";
import { bus, EVENTS } from "@/services/events.js";
import { Logo } from "@/tui/components/logo.js";
import { InterruptRenderer, InterruptProvider, useInterruptActions, useInterruptActive, useSetInterruptActive, type InterruptResolve } from "./interrupt.js";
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

function extractReasoning(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((b: any) => b.thinking || b.type === "reasoning")
    .map((b: any) => b.thinking || b.text || "")
    .join("\n");
}

/** Convert LangChain messages → ThreadMessageLike. Groups consecutive AI+Tool sequences
 *  into a single assistant message per round (user question → all ReAct steps → final answer). */
function langChainToThreadLike(raw: any[]): ThreadMessageLike[] {
  const out: ThreadMessageLike[] = [];
  for (let i = 0; i < raw.length; i++) {
    const m = raw[i];
    const type = getMsgType(m);
    if (!type) continue;

    const getContent = (msg: any) => msg._getType ? msg.content : (msg?.kwargs?.content ?? msg.content ?? "");
    const getToolCalls = (msg: any) => msg._getType ? (msg.tool_calls || []) : (msg?.kwargs?.tool_calls ?? msg.tool_calls ?? []);

    if (type === "human") {
      out.push({ role: "user", content: [{ type: "text", text: textOf(getContent(m)) }] });
    } else if (type === "ai") {
      // Collect consecutive AI+Tool messages. Break when adjacent AI messages
      // come from different source sessions (prevents merging cron/task results).
      const sourceId = (m as any).kwargs?.response_metadata?.sourceSessionId
        ?? (m as any).response_metadata?.sourceSessionId;
      const parts: any[] = [];
      let start = i;
      while (start < raw.length) {
        const st = getMsgType(raw[start]);
        if (st !== "ai" && st !== "tool") break;

        if (st === "ai") {
          // Don't merge AI messages from different source sessions
          if (start > i) {
            const nextSourceId = (raw[start] as any).kwargs?.response_metadata?.sourceSessionId
              ?? (raw[start] as any).response_metadata?.sourceSessionId;
            if (nextSourceId !== sourceId) break;
          }

          const aiContent = getContent(raw[start]);
          const reasoning = extractReasoning(aiContent);
          if (reasoning) parts.push({ type: "reasoning", text: reasoning });

          const tcs = getToolCalls(raw[start]).map((tc: any) => ({
            type: "tool-call" as const,
            toolCallId: tc.id || crypto.randomUUID(),
            toolName: tc.name,
            args: tc.args || {},
            argsText: typeof tc.args === "string" ? tc.args : JSON.stringify(tc.args || {}),
          }));

          // Look ahead for ToolMessages matching these tool calls
          let k = start + 1;
          while (k < raw.length && getMsgType(raw[k]) === "tool") {
            const tc = textOf(getContent(raw[k]));
            const idx = Math.min(k - start - 1, tcs.length - 1);
            if (idx >= 0) (tcs[idx] as any).result = tc;
            k++;
          }
          for (const tc of tcs) {
            const part: any = { type: "tool-call", toolCallId: tc.toolCallId, toolName: tc.toolName, args: tc.args, argsText: tc.argsText };
            if (tc.result !== undefined) part.result = tc.result;
            parts.push(part);
          }

          // Skip tool messages that were already consumed
          while (start + 1 < raw.length && getMsgType(raw[start + 1]) === "tool") start++;

          const txt = textOf(aiContent);
          if (txt) parts.push({ type: "text", text: txt });
        }
        start++;
      }
      out.push({ role: "assistant", content: parts, status: { type: "complete", reason: "stop" } as const });
      i = start - 1;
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
  const interruptActive = useInterruptActive();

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
    { isActive: !interruptActive },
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
            {interruptActive ? (
              <Text dimColor>{"Waiting for your response above..."}</Text>
            ) : (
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
            )}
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
  const { onResolve, resolvedIds, resolvedLabels, markResolved } = useInterruptActions();
  const setActive = useSetInterruptActive();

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

            // Interactive tool — resolved vs pending
            const argLabel = meta?.displayKeys
              ? meta.displayKeys.map((k: string) => String(((p.args ?? {}) as any)[k] ?? "")).filter(Boolean).join(" ")
              : "";

            if (meta?.interactive) {
              const tcId = p.toolCallId as string;
              if (!done && resolvedIds.has(tcId)) {
                const label = resolvedLabels.get(tcId);
                return (
                  <Box key={i} flexDirection="column">
                    <Box>
                      <Text dimColor>{"⎿ "}</Text>
                      <Text bold color="green">{"● "}{p.toolName}</Text>
                      {argLabel && <Text dimColor> ({argLabel.slice(0, 60)})</Text>}
                      <Text dimColor>{label ? ` chose: ${label}` : " resolved"}</Text>
                    </Box>
                  </Box>
                );
              }
              if (!done) {
                const args = (p.args ?? {}) as Record<string, any>;
                const options: string[] = args.options ?? [];
                return (
                  <InterruptRenderer
                    key={i}
                    data={{ type: "ask_user", message: args.message ?? "", options }}
                    onResolve={(resolve) => {
                      const lbl = resolve.type === "ask_user"
                        ? resolve.value.custom ?? options[resolve.value.selected ?? 0] ?? ""
                        : "resolved";
                      markResolved(tcId, lbl);
                      onResolve(resolve);
                    }}
                    onActiveChange={setActive}
                  />
                );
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
                  <Box marginLeft={2} marginRight={2} flexDirection="column">
                    {p.isError ? (
                      <Text color="red">{String(p.result)}</Text>
                    ) : meta?.showDiff ? (
                      <DiffBlock text={String(p.result)} />
                    ) : (
                      <FoldResult text={String(p.result)} />
                    )}
                    {meta?.timing && (p as any)._timing && (
                      <Box>
                        <Text dimColor>{"⎿ "}took {(p as any)._timing}</Text>
                      </Box>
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

  // ── Interrupt handling: Promise-based, single adapter run ──
  const interruptDeferred = useRef<{ resolve: (r: InterruptResolve) => void } | null>(null);

  const handleResolve = useCallback((resolve: InterruptResolve) => {
    interruptDeferred.current?.resolve(resolve);
    interruptDeferred.current = null;
  }, []);

  const chatModel: ChatModelAdapter = useMemo(
    () =>
      createChatModelAdapter({
        sessionId,
        onCommand: handleCommand,
        onInterrupt: () =>
          new Promise<InterruptResolve>((resolve) => {
            interruptDeferred.current = { resolve };
          }),
      }),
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

  // Listen for cron/task results — append assistant result directly, no user-message trigger
  useEffect(() => {
    const handler = (payload: { sessionId: string; assistantMsg: any }) => {
      if (payload.sessionId !== sessionId) return;
      runtimeRef.current.thread.append({
        role: "assistant",
        content: [{ type: "text", text: payload.assistantMsg.content }],
      });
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
        <InterruptProvider onResolve={handleResolve}>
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
              <Box marginY={1} marginLeft={2} marginRight={2} >
                <LoadingPrimitive.Spinner variant="dots" />
              </Box>
            </LoadingPrimitive.Root>

            <InputArea sessionId={sessionId} />
          </ThreadPrimitive.Root>
        </InterruptProvider>
      </AssistantRuntimeProvider>
    </Box>
  );
};
