import { useState, useCallback, useEffect, useRef } from "react";
import { getSession as getSessionConfig, createSession as createSessionInStore, setActiveSession, listSessions } from "@/services/session.js";
import { bus, EVENTS } from "@/services/events.js";
import { getAgentState, isAgentInitialized } from "@/agents/index.js";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolCalls?: Array<{ tool: string; args: Record<string, any> }>;
  toolResults?: Array<{ output: string }>;
  thinking?: string;
}

/** Convert a LangChain BaseMessage to TUI Message format */
function fromBaseMessage(m: any): Message | null {
  const type = m._getType?.() ?? m.getType?.();
  const content = m.content;

  const extractText = (c: any): string => {
    if (typeof c === "string") return c;
    if (Array.isArray(c)) return c.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    return String(c || "");
  };
  const extractThinking = (c: any): string | undefined => {
    if (typeof c === "string") return undefined;
    if (Array.isArray(c)) {
      const t = c.filter((b: any) => b.type === "thinking").map((b: any) => b.thinking).join("");
      return t || undefined;
    }
    return undefined;
  };

  if (type === "human") {
    return { id: crypto.randomUUID(), role: "user", content: extractText(content) };
  }
  if (type === "ai") {
    const text = extractText(content);
    const thinking = extractThinking(content);
    const toolCalls = m.tool_calls?.map((tc: any) => ({ tool: tc.name, args: tc.args || {} }));
    return { id: crypto.randomUUID(), role: "assistant", content: text, toolCalls, thinking };
  }
  // Tool and system messages are folded into the parent AI message by the graph
  return null;
}

/** Load messages from checkpoint state */
async function loadMessagesFromCheckpoint(sessionId: string): Promise<Message[]> {
  if (!isAgentInitialized()) return [];
  try {
    const state = await getAgentState(sessionId);
    if (!state?.values?.messages) return [];
    const msgs: Message[] = [];
    let i = 0;
    while (i < state.values.messages.length) {
      const m = state.values.messages[i];
      const tui = fromBaseMessage(m);
      if (tui) {
        // Collect tool results that follow an AI message with tool calls
        if (tui.toolCalls?.length) {
          const results: Array<{ output: string }> = [];
          let j = i + 1;
          while (j < state.values.messages.length) {
            const nm = state.values.messages[j];
            if (nm._getType?.() === "tool") {
              results.push({ output: typeof nm.content === "string" ? nm.content : String(nm.content || "") });
              j++;
            } else break;
          }
          if (results.length) tui.toolResults = results;
          i = j - 1;
        }
        msgs.push(tui);
      }
      i++;
    }
    return msgs;
  } catch {
    return [];
  }
}

interface Session {
  id: string;
  name: string;
  messages: Message[];
  createdAt: number;
}

interface SessionHook {
  sessions: Session[];
  currentSession: Session | null;
  switchSession: (id: string) => Promise<void>;
  newSession: () => void;
  addMsg: (msg: Message) => void;
  updateLastMsg: (msgId: string, content: string, extra?: { toolCalls?: any[]; toolResults?: any[]; thinking?: string }) => void;
}

// Session list initialized from file (messages loaded lazily from checkpoint)
let sessionList: Session[] = [];
const persisted = listSessions();
for (const meta of persisted) {
  sessionList.push({ id: meta.id, name: meta.id, messages: [], createdAt: meta.createdAt });
}
if (sessionList.length === 0) {
  const s = createSessionInStore("main");
  sessionList = [{ id: s.id, name: s.id, messages: [], createdAt: s.createdAt }];
}
let currentId: string = sessionList[0].id;

export function useSession(): SessionHook {
  const [sessions, setSessions] = useState<Session[]>(sessionList);
  const [activeId, setActiveId] = useState<string | null>(currentId);

  // Listen for cron/task results — inject into in-memory state only (checkpoint has its own thread)
  useEffect(() => {
    const handler = (payload: { sessionId: string; userMsg: Message; assistantMsg: Message }) => {
      const { sessionId, userMsg, assistantMsg } = payload;
      if (!sessionList.find(s => s.id === sessionId)) {
        const s = createSessionInStore(sessionId);
        sessionList.push({ id: s.id, name: s.id, messages: [], createdAt: s.createdAt });
      }
      sessionList = sessionList.map(s => {
        if (s.id !== sessionId) return s;
        const existing = new Set(s.messages.map(m => m.id));
        const toAdd = [userMsg, assistantMsg].filter(m => !existing.has(m.id));
        return { ...s, messages: [...s.messages, ...toAdd] };
      });
      setSessions([...sessionList]);
    };
    bus.on(EVENTS.CRON_RESULT, handler);
    bus.on(EVENTS.TASK_RESULT, handler);
    return () => { bus.off(EVENTS.CRON_RESULT, handler); bus.off(EVENTS.TASK_RESULT, handler); };
  }, []);

  const switchSession = useCallback(async (id: string) => {
    currentId = id;
    setActiveId(id);
    setActiveSession(id);

    // Load from checkpoint
    const msgs = await loadMessagesFromCheckpoint(id);

    const existing = sessionList.find(s => s.id === id);
    if (existing) {
      sessionList = sessionList.map(s => s.id === id ? { ...s, messages: msgs } : s);
    } else {
      const s = getSessionConfig(id);
      sessionList = [{ id, name: id, messages: msgs, createdAt: s?.config?.createdAt ?? Date.now() }, ...sessionList];
    }
    setSessions([...sessionList]);
  }, []);

  const newSession = useCallback(() => {
    const s = createSessionInStore(crypto.randomUUID());
    const sess: Session = { id: s.id, name: s.id, messages: [], createdAt: s.createdAt };
    sessionList = [sess, ...sessionList];
    setSessions([...sessionList]);
    currentId = s.id;
    setActiveId(s.id);
  }, []);

  const addMsg = useCallback((msg: Message) => {
    const sid = currentId || "main";
    sessionList = sessionList.map(s =>
      s.id === sid ? { ...s, messages: [...s.messages, msg] } : s
    );
    setSessions([...sessionList]);
  }, [activeId]);

  const streamTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFlushRef = useRef(0);

  const updateLastMsg = useCallback((msgId: string, content: string, extra?: any) => {
    const sid = currentId || "main";
    sessionList = sessionList.map(s => {
      if (s.id !== sid) return s;
      const msgs = s.messages.map(m => m.id === msgId ? { ...m, content, ...(extra || {}) } : m);
      if (!msgs.find(m => m.id === msgId)) msgs.push({ id: msgId, role: "assistant", content, ...(extra || {}) });
      return { ...s, messages: msgs };
    });
    const now = Date.now();
    if (now - lastFlushRef.current >= 80) {
      lastFlushRef.current = now;
      setSessions([...sessionList]);
      if (streamTimerRef.current) { clearTimeout(streamTimerRef.current); streamTimerRef.current = null; }
      return;
    }
    if (!streamTimerRef.current) {
      streamTimerRef.current = setTimeout(() => {
        streamTimerRef.current = null;
        lastFlushRef.current = Date.now();
        setSessions([...sessionList]);
      }, 80);
    }
  }, [activeId]);

  useEffect(() => () => {
    if (streamTimerRef.current) clearTimeout(streamTimerRef.current);
  }, []);

  const currentSession = sessions.find(s => s.id === activeId) || null;

  return { sessions, currentSession, switchSession, newSession, addMsg, updateLastMsg };
}

export function getSession(id: string): Session | undefined {
  return sessionList.find(s => s.id === id);
}
export async function createNewSession(name?: string): Promise<string> {
  const { createSession: cs } = await import("@/services/session.js");
  const s = cs(name || crypto.randomUUID());
  return s.id;
}
export function getCurrentSession(id: string) {
  return sessionList.find(s => s.id === id);
}
