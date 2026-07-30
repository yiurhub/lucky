/** Lucky TUI runtime — minimal CC-parity primitives for the message
 *  thread and composer. The previous `@assistant-ui/react-ink` package
 *  was incompatible (broken peer deps, unmaintained) and removed; this
 *  module re-implements only what lucky's TUI actually calls, in the
 *  exact shapes the components import them in. Everything here is
 *  intentionally inert on the runtime side — lucky's own stores
 *  (`expand-store`, `phase-store`, `mode-store`, `usage-store`,
 *  `spinner-activity`, `picker-store`) drive the actual interactive
 *  state. The runtime module exists to (1) keep the import surface
 *  stable and (2) align component contracts with Claude-Code 1:1. */

import React, { type FC } from "react";
import { Box } from "ink";
import { useContext, createContext, useState, useEffect, useRef, useCallback, useMemo, type ReactNode } from "react";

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

/* ── Runtime context — own wire, populated by REPL from the agent
 * stream. Components read with useRuntime() / useAuiState(selector)
 * instead of touching the global assistant-ui store. */

interface RuntimeShape {
  messages: ThreadMessageLike[];
  composer: { text: string };
  isRunning: boolean;
  thread: { messages: ThreadMessageLike[]; append: (...args: any[]) => void; cancelRun: () => void; getState: () => any; reset: (...args: any[]) => void; startRun: (...args: any[]) => void; setMessages: (...args: any[]) => void };
}

const RuntimeContext = createContext<RuntimeShape | null>(null);

export function useRuntime(): RuntimeShape {
  const r = useContext(RuntimeContext);
  if (!r) throw new Error("useRuntime must be called inside <AssistantRuntimeProvider>");
  return r;
}

/** useAuiState — selector over the runtime snapshot. Same shape as
 *  the assistant-ui hook so callers' selectors (`s => s.composer.text`)
 *  continue to compile and read from our own runtime. */
export function useAuiState<T = unknown>(selector: (s: RuntimeShape) => T): T {
  const r = useRuntime();
  const [v, setV] = useState<T>(() => selector(r));
  const last = useRef<T>(v);
  useEffect(() => {
    const next = selector(r);
    if (!shallowEqual(last.current, next)) {
      last.current = next;
      setV(next);
    }
  }, [r, selector]);
  return v;
}

function shallowEqual(a: any, b: any): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}

/** useAui — exposes the composer controller. Returns an inert stub
 *  matching the shape lucky's InputArea uses (`aui.composer().setText/send`). */
export function useAui(): {
  composer: () => {
    setText: (v: string) => Promise<void>;
    send: () => void;
    text: () => string;
  };
} {
  const ref = useRef<string>("");
  const setText = useCallback(async (v: string) => { ref.current = v; }, []);
  const send = useCallback(() => { /* wired by REPL via the bus */ }, []);
  return useMemo(() => ({
    composer: () => ({ setText, send, text: () => ref.current }),
  }), [setText, send]);
}

/** ComposerPrimitive — pass-through wrapper. lucky's InputArea wraps
 *  its composer inside `<ComposerPrimitive.Root>`; the actual UI lives
 *  in InputArea itself (MultilineInput, CommandMenu, MentionMenu). */
export const ComposerPrimitive = {
  Root: function ComposerRoot(props: { children?: ReactNode; flexDirection?: string }): any {
    return props?.children ?? null;
  },
};

/** DiffPrimitive — minimal stub. The CC-parity renderer lives in
 *  `src/tui/cc/StructuredDiffList.js` (already imported by DiffView
 *  for the per-tool diff surface); the assistant-ui style components
 *  here are no-ops so the import shape survives until that surface is
 *  retired. */
export const DiffPrimitive = {
  Root: function DiffRoot(props: { children?: unknown; files?: unknown; width?: string | number }): any {
    return props?.children ?? null;
  },
  Content: function DiffContent(props: any): any {
    return props?.children ?? null;
  },
};

/** AssistantRuntimeProvider — wrap the REPL in the runtime context.
 *  `messages` is the canonical thread list (renderable rows + queued
 *  user input). `controller` carries the imperative methods
 *  (append/cancel/reset/start) the InputArea talks to. */
export interface RuntimeController {
  append: (msg: ThreadMessageLike) => void;
  cancelRun: () => void;
  reset: (msgs?: ThreadMessageLike[]) => void;
  startRun: (msgs: ThreadMessageLike[]) => void;
  setMessages: (msgs: ThreadMessageLike[]) => void;
  getState: () => { messages: ThreadMessageLike[]; isRunning: boolean; composer: { text: string } };
}

export const AssistantRuntimeProvider: FC<{
  children?: ReactNode;
  runtime?: unknown;
  windowSize?: unknown;
  messages?: ThreadMessageLike[];
  controller?: RuntimeController;
}> = ({ children, messages = [], controller }) => {
  const [m, setM] = useState<ThreadMessageLike[]>(messages);
  useEffect(() => { setM(messages); }, [messages]);
  const value: RuntimeShape = useMemo(() => {
    const c = controller ?? {
      append: () => {},
      cancelRun: () => {},
      reset: () => setM([]),
      startRun: () => {},
      setMessages: (next: ThreadMessageLike[]) => setM(next),
      getState: () => ({ messages: m, isRunning: false, composer: { text: "" } }),
    };
    return {
      messages: m,
      composer: { text: "" },
      isRunning: false,
      thread: {
        messages: m,
        append: c.append,
        cancelRun: c.cancelRun,
        reset: c.reset,
        startRun: c.startRun,
        setMessages: c.setMessages,
        getState: c.getState,
      },
    };
  }, [m, controller]);
  return React.createElement(RuntimeContext.Provider, { value }, children as any);
};

/** useLocalRuntime — returns the controller-bound runtime. The TUI's
 *  REPL passes its own adapter + window hooks; this returns the same
 *  context shape so call sites don't need to branch.
 *  ponytail: REPL calls `useLocalRuntime(chatModel)` BEFORE rendering
 *  `<AssistantRuntimeProvider>` to wire the runtime ref — at that
 *  point no provider is mounted. Return a no-op stub from a module-
 *  level singleton so the call doesn't throw; the ref is overwritten
 *  by the provider's value once mounted. */
const stubRuntime: RuntimeShape = {
  messages: [],
  composer: { text: "" },
  isRunning: false,
  thread: {
    messages: [],
    append: () => {},
    cancelRun: () => {},
    reset: () => {},
    startRun: () => {},
    setMessages: () => {},
    getState: () => stubRuntime,
  },
};
export function useLocalRuntime(_adapter: ChatModelAdapter, _opts?: unknown): { thread: RuntimeShape["thread"] } {
  const r = useContext(RuntimeContext) ?? stubRuntime;
  return { thread: r.thread };
}

/** ThreadPrimitive — passes through children. The Messages component
 *  reads `runtime.messages` directly; ThreadPrimitive.* are layout
 *  wrappers. */
export const ThreadPrimitive = {
  Root: function ThreadRoot(props: { children?: ReactNode }): any {
    return props?.children ?? null;
  },
  Viewport: function ThreadViewport(props: { children?: ReactNode }): any {
    return props?.children ?? null;
  },
  Empty: function ThreadEmpty(props: { children?: ReactNode }): any {
    return props?.children ?? null;
  },
  Messages: function ThreadMessages(props: { children?: ReactNode | (() => ReactNode); windowSize?: number }): any {
    const c = props?.children;
    return typeof c === "function" ? (c as () => ReactNode)() : (c ?? null);
  },
};

/** LoadingPrimitive — minimal spinner. CC uses ink's `useSpinner` /
 *  status bars; we expose the slot so REPL compiles, and render a
 *  static glyph (the actual spinner lives in `phase-store` and
 *  `StatusBar`). */
type LoadingPrimitiveT = FC & { Root: FC<{ children?: ReactNode }> };
const LoadingPrimitiveImpl = (() => null) as unknown as LoadingPrimitiveT;
LoadingPrimitiveImpl.Root = ({ children }: { children?: ReactNode }) => children as any ?? null;
export const LoadingPrimitive: LoadingPrimitiveT = LoadingPrimitiveImpl;