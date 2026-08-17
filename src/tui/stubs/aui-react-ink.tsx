/** Lucky TUI runtime - real, working primitives mirroring Claude Code's
 *  data-flow model (REPL owns messages + composer; ref is source of truth;
 *  raw `for await` over the adapter generator drives streaming).
 *
 *  This replaces the previous inert `@assistant-ui/react-ink` stub, whose
 *  `composer().setText` wrote only a local ref and `send()` was a no-op - so
 *  the composer text never reached the input (controlled `MultilineInput`
 *  stayed empty) and the adapter's `run` generator was never consumed (no
 *  conversation, no streaming, no `/` command trigger). Everything here is
 *  live: the runtime holds the canonical thread + composer state, runs the
 *  adapter, and streams snapshots into the last assistant message.
 *
 *  Context isolation (CC parity): CC passes `messages` to `<Messages>` as a
 *  prop so the prompt input does not re-render on every streamed token. We
 *  achieve the same by splitting the runtime into two contexts - Messages
 *  (churns every token, only the message list subscribes) and Composer
 *  (text / isRunning / stable send+setText, only the input subscribes). */

import React, { type FC } from "react";
import { Box } from "ink";
import { useContext, createContext, useState, useRef, useMemo, useCallback, type ReactNode } from "react";

export interface ThreadMessageLike {
  role: "user" | "assistant" | "system";
  content: Array<
    | { type: "text"; text: string }
    | { type: "reasoning"; text: string }
    | {
        type: "tool-call";
        toolCallId: string;
        toolName: string;
        args: unknown;
        argsText?: string;
        result?: string;
        skipDiff?: boolean;
        _timing?: string;
      }
  >;
  metadata?: { custom?: Record<string, unknown> };
  status?: { type: "running" | "complete" | "incomplete"; reason?: string; error?: unknown };
}

export interface ThreadMessage extends ThreadMessageLike {}

export interface ChatModelAdapter {
  run: (opts: {
    messages: ThreadMessageLike[];
    abortSignal: AbortSignal;
  }) => AsyncGenerator<
    | { content: ThreadMessageLike["content"]; status?: ThreadMessageLike["status"] }
    | { status: { type: string; reason?: string; error?: unknown } },
    void,
    unknown
  >;
}

/** Imperative surface the REPL / commands / interrupt flow drive. `thread`
 *  is the stable handle external code holds via `runtimeRef.current.thread`.
 *  Methods are stable (useCallback) so context consumers don't churn. */
export interface RuntimeController {
  append: (msg: ThreadMessageLike) => void;
  cancelRun: () => void;
  reset: (msgs?: ThreadMessageLike[]) => void;
  startRun: (msgs: ThreadMessageLike[]) => void;
  setMessages: (msgs: ThreadMessageLike[]) => void;
  getState: () => { messages: ThreadMessageLike[]; isRunning: boolean; composer: { text: string } };
}

interface ThreadHandle extends RuntimeController {
  messages: ThreadMessageLike[];
}

interface Runtime {
  messages: ThreadMessageLike[];
  text: string;
  isRunning: boolean;
  setText: (v: string) => void;
  send: (text?: string) => void;
  thread: ThreadHandle;
}

// ── Split contexts ──
// MessagesContext churns on every streamed token (only MessageLine reads it).
// ComposerContext changes only on text / isRunning flips (only InputArea reads it).
const MessagesContext = createContext<{ messages: ThreadMessageLike[] } | null>(null);
const ComposerContext = createContext<{
  text: string;
  isRunning: boolean;
  setText: (v: string) => void;
  send: (text?: string) => void;
  thread: ThreadHandle;
} | null>(null);

export function useRuntime(): { messages: ThreadMessageLike[] } {
  const c = useContext(MessagesContext);
  if (!c) throw new Error("useRuntime must be called inside <AssistantRuntimeProvider>");
  return c;
}

/** Selector over the composer-side runtime snapshot. Reads ComposerContext
 *  only (never MessagesContext) so the input does not re-render on streamed
 *  tokens - only when `text` / `isRunning` change. */
export function useAuiState<T = unknown>(
  selector: (s: { composer: { text: string }; isRunning: boolean }) => T,
): T {
  const c = useContext(ComposerContext);
  if (!c) throw new Error("useAuiState must be called inside <AssistantRuntimeProvider>");
  return selector({ composer: { text: c.text }, isRunning: c.isRunning });
}

/** Composer controller - the shape lucky's InputArea uses
 *  (`aui.composer().setText/send/text`). `setText` is synchronous-ref + state
 *  so a subsequent `send()` in the same tick reads the new value (no
 *  setText/send race). Returns a Promise to match the legacy contract. */
export function useAui(): {
  composer: () => {
    setText: (v: string) => Promise<void>;
    send: (text?: string) => void;
    text: () => string;
  };
} {
  const c = useContext(ComposerContext);
  if (!c) throw new Error("useAui must be called inside <AssistantRuntimeProvider>");
  return useMemo(
    () => ({
      composer: () => ({
        setText: (v: string) => {
          c.setText(v);
          return Promise.resolve();
        },
        send: (text?: string) => c.send(text),
        text: () => c.text,
      }),
    }),
    [c],
  );
}

/** ComposerPrimitive - pass-through wrapper. lucky's InputArea wraps its
 *  composer inside `<ComposerPrimitive.Root>`; the actual UI lives in
 *  InputArea itself (MultilineInput, CommandMenu, MentionMenu). */
export const ComposerPrimitive = {
  Root: function ComposerRoot(props: { children?: ReactNode; flexDirection?: string }): any {
    return props?.children ?? null;
  },
};

/** DiffPrimitive - minimal stub. The CC-parity renderer lives in
 *  `src/tui/components/StructuredDiff/`; these are no-ops kept so the import
 *  shape survives. */
export const DiffPrimitive = {
  Root: function DiffRoot(props: { children?: unknown; files?: unknown; width?: string | number }): any {
    return props?.children ?? null;
  },
  Content: function DiffContent(props: any): any {
    return props?.children ?? null;
  },
};

/** AssistantRuntimeProvider - injects the runtime (built by `useLocalRuntime`
 *  in the REPL) as the two split contexts. */
export const AssistantRuntimeProvider: FC<{
  children?: ReactNode;
  runtime: Runtime;
  // Legacy props accepted for back-compat, ignored - the runtime owns state.
  messages?: unknown;
  controller?: unknown;
  windowSize?: unknown;
}> = ({ children, runtime }) => {
  const messagesValue = useMemo(() => ({ messages: runtime.messages }), [runtime.messages]);
  const composerValue = useMemo(
    () => ({
      text: runtime.text,
      isRunning: runtime.isRunning,
      setText: runtime.setText,
      send: runtime.send,
      thread: runtime.thread,
    }),
    [runtime.text, runtime.isRunning, runtime.setText, runtime.send, runtime.thread],
  );
  return React.createElement(
    MessagesContext.Provider,
    { value: messagesValue },
    React.createElement(ComposerContext.Provider, { value: composerValue }, children as any),
  );
};

/** Build the runtime. Holds the canonical thread + composer state and runs
 *  the adapter. The ref is the source of truth (CC Zustand pattern): every
 *  setter mutates the ref synchronously then schedules the React render, so
 *  imperative readers (`getState`, command handlers) never see stale state. */
export function useLocalRuntime(
  adapter: ChatModelAdapter,
  opts?: { initialMessages?: readonly ThreadMessageLike[] },
): Runtime {
  const [messages, setMessagesState] = useState<ThreadMessageLike[]>(
    () => (opts?.initialMessages as ThreadMessageLike[] | undefined) ?? [],
  );
  const [text, setTextState] = useState("");
  const [isRunning, setIsRunning] = useState(false);

  const messagesRef = useRef(messages);
  const textRef = useRef(text);
  const isRunningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;

  // ref-mirror setter: ref first (source of truth), then React state.
  const setMessages = useCallback(
    (next: ThreadMessageLike[] | ((prev: ThreadMessageLike[]) => ThreadMessageLike[])) => {
      const resolved =
        typeof next === "function" ? (next as (p: ThreadMessageLike[]) => ThreadMessageLike[])(messagesRef.current) : next;
      messagesRef.current = resolved;
      setMessagesState(resolved);
    },
    [],
  );
  const setText = useCallback((v: string) => {
    textRef.current = v;
    setTextState(v);
  }, []);

  const thread: ThreadHandle = useMemo(
    () => ({
      get messages() {
        return messagesRef.current;
      },
      append: (msg) => setMessages((m) => [...m, msg]),
      reset: (next) => setMessages(next ?? []),
      setMessages: (next) => setMessages(next),
      cancelRun: () => {
        abortRef.current?.abort();
        isRunningRef.current = false;
        setIsRunning(false);
      },
      startRun: () => {
        isRunningRef.current = true;
        setIsRunning(true);
      },
      getState: () => ({
        messages: messagesRef.current,
        isRunning: isRunningRef.current,
        composer: { text: textRef.current },
      }),
    }),
    [setMessages],
  );

  /** Send a turn. Appends the user message + an empty assistant placeholder,
   *  then `for await`s the adapter generator, updating the placeholder's
   *  content/status in place per snapshot (new array identity triggers the
   *  re-render). Concurrency guard: a running turn ignores new sends (CC
   *  `QueryGuard` parity). Interrupts park inside the adapter via
   *  `onInterrupt` (wired in the REPL) - the generator simply awaits there. */
  const send = useCallback(
    (overrideText?: string) => {
      if (isRunningRef.current) return;
      const content = (overrideText ?? textRef.current).trim();
      if (!content) return;

      const base = messagesRef.current;
      const userMsg: ThreadMessageLike = { role: "user", content: [{ type: "text", text: content }] };
      const assistantMsg: ThreadMessageLike = { role: "assistant", content: [], status: { type: "running" } };
      setMessages([...base, userMsg, assistantMsg]);
      setText("");
      isRunningRef.current = true;
      setIsRunning(true);

      const controller = new AbortController();
      abortRef.current = controller;

      const run = async () => {
        try {
          const gen = adapterRef.current.run({
            messages: [...base, userMsg],
            abortSignal: controller.signal,
          });
          for await (const snap of gen) {
            if (controller.signal.aborted) break;
            // Replace the last message (the streaming placeholder) with a NEW
            // object so React.memo on MessageRow detects the change and only
            // this row re-renders (CC parity: per-row memoization). Other rows
            // keep their refs and skip — O(1) render per token, not O(n).
            setMessages((prev) => {
              if (!prev.length) return prev;
              const next: ThreadMessageLike = { ...prev[prev.length - 1] };
              // Only overwrite content when the snapshot actually carries text
              // parts — a bare status snapshot (silent command, e.g. /compact
              // after its own thread.reset) must not blank the tail message.
              const c = (snap as any).content;
              if (c && (!Array.isArray(c) || c.length > 0)) (next as any).content = c;
              if ((snap as any).status) (next as any).status = (snap as any).status;
              const copy = prev.slice();
              copy[copy.length - 1] = next;
              return copy;
            });
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setMessages((prev) => {
            if (!prev.length) return prev;
            const last = prev[prev.length - 1];
            const next: ThreadMessageLike = {
              ...last,
              content: [...((last as any).content as any[]), { type: "text", text: msg }],
              status: { type: "incomplete", reason: "error", error: msg },
            };
            const copy = prev.slice();
            copy[copy.length - 1] = next;
            return copy;
          });
        } finally {
          isRunningRef.current = false;
          setIsRunning(false);
          abortRef.current = null;
        }
      };
      void run();
    },
    [setMessages, setText],
  );

  return useMemo<Runtime>(
    () => ({ messages, text, isRunning, setText, send, thread }),
    [messages, text, isRunning, setText, send, thread],
  );
}

/** ThreadPrimitive - pass-through layout wrappers. MessageLine reads
 *  `useRuntime().messages` directly; these just preserve the call shape. */
export const ThreadPrimitive = {
  Root: function ThreadRoot(props: { children?: ReactNode }): any {
    return props?.children ?? null;
  },
  Viewport: function ThreadViewport(props: { children?: ReactNode }): any {
    return props?.children ?? null;
  },
  Empty: function ThreadEmpty(props: { children?: ReactNode }): any {
    // CC parity: the empty state renders only while the thread is empty.
    const c = useContext(MessagesContext);
    return (c?.messages.length === 0 ? props?.children : null) ?? null;
  },
  Messages: function ThreadMessages(props: { children?: ReactNode | (() => ReactNode); windowSize?: number }): any {
    const c = props?.children;
    return typeof c === "function" ? (c as () => ReactNode)() : (c ?? null);
  },
};

/** LoadingPrimitive - pass-through slot. The real spinner lives in
 *  `PhaseLoader` (driven by the phase store the adapter updates). */
type LoadingPrimitiveT = FC & { Root: FC<{ children?: ReactNode }> };
const LoadingPrimitiveImpl = (() => null) as unknown as LoadingPrimitiveT;
LoadingPrimitiveImpl.Root = ({ children }: { children?: ReactNode }) => (children as any) ?? null;
export const LoadingPrimitive: LoadingPrimitiveT = LoadingPrimitiveImpl;
