import { useState, useCallback, useEffect, useRef } from "react";
import { getSession as getSessionFromStore, createSession as createSessionInStore, addMessage, setActiveSession, listSessions } from "@/services/session.js";
import { bus, EVENTS } from "@/services/events.js";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolCalls?: Array<{ tool: string; args: Record<string, any> }>;
  toolResults?: Array<{ output: string }>;
  thinking?: string;
}

/** Deserialize LangChain messages and merge tool call + result pairs into one message */
function deserializeAll(raw: any[]): Message[] {
  const out: Message[] = [];
  for (let i = 0; i < raw.length; i++) {
    const m = raw[i];
    if (!m?.id?.[2]) continue;
    const type = m.id[2] as string;
    const content = m.kwargs?.content || "";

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

    if (type === "HumanMessage") {
      out.push({ id: crypto.randomUUID(), role: "user", content: extractText(content) });
    } else if (type === "AIMessage") {
      const text = extractText(content);
      const thinking = extractThinking(content);
      const toolCalls = m.kwargs?.tool_calls?.map((tc: any) => ({ tool: tc.name, args: tc.args || {} }));
      const toolResults: Array<{ output: string }> = [];
      let j = i + 1;
      while (j < raw.length && raw[j]?.id?.[2] === "ToolMessage") {
        toolResults.push({ output: extractText(raw[j].kwargs?.content || "") });
        j++;
      }
      out.push({ id: crypto.randomUUID(), role: "assistant", content: text, toolCalls, toolResults: toolResults.length ? toolResults : undefined, thinking });
      i = j - 1;
    } else if (type === "SystemMessage") {
      out.push({ id: crypto.randomUUID(), role: "assistant", content: extractText(content) });
    }
  }
  return out;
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
  switchSession: (id: string) => void;
  newSession: () => void;
  addMsg: (msg: Message) => void;
  updateLastMsg: (msgId: string, content: string, extra?: { toolCalls?: any[]; toolResults?: any[]; thinking?: string }) => void;
}

// Load persisted sessions on startup
let sessionList: Session[] = [];
const persisted = listSessions();
for (const meta of persisted) {
  const full = getSessionFromStore(meta.id);
  sessionList.push({
    id: meta.id, name: meta.id, createdAt: meta.createdAt,
    messages: deserializeAll(full?.messages || []),
  });
}
if (sessionList.length === 0) {
  const s = createSessionInStore("main");
  sessionList = [{ id: s.id, name: s.id, messages: [], createdAt: s.createdAt }];
}
let currentId: string = sessionList[0].id;

export function useSession(): SessionHook {
  const [sessions, setSessions] = useState<Session[]>(sessionList);
  const [activeId, setActiveId] = useState<string | null>(currentId);

  // Listen for cron results pushed into the process (e.g. from scheduled jobs)
  useEffect(() => {
    const handler = (payload: { sessionId: string; userMsg: Message; assistantMsg: Message }) => {
      const { sessionId, userMsg, assistantMsg } = payload;
      // Ensure session exists in the list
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

  const switchSession = useCallback((id: string) => {
    const s = getSessionFromStore(id);
    if (!s) return;
    currentId = id;
    setActiveId(id);
    setActiveSession(id);
    // Reload messages with proper deserialization
    const deserialized = deserializeAll(s.messages || []);
    const existing = sessionList.find(sess => sess.id === id);
    if (existing) {
      sessionList = sessionList.map(sess => sess.id === id ? { ...sess, messages: deserialized } : sess);
    } else {
      sessionList = [{ id, name: id, messages: deserialized, createdAt: s.config.createdAt }, ...sessionList];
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
    addMessage(sid, { role: msg.role, content: msg.content }); // persist to disk
    sessionList = sessionList.map(s =>
      s.id === sid ? { ...s, messages: [...s.messages, msg] } : s
    );
    setSessions([...sessionList]);
  }, [activeId]);

  const streamTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFlushRef = useRef(0);

  const updateLastMsg = useCallback((msgId: string, content: string, extra?: any) => {
    const sid = currentId || "main";
    // Always update module-level data immediately
    sessionList = sessionList.map(s => {
      if (s.id !== sid) return s;
      const msgs = s.messages.map(m => m.id === msgId ? { ...m, content, ...(extra || {}) } : m);
      if (!msgs.find(m => m.id === msgId)) msgs.push({ id: msgId, role: "assistant", content, ...(extra || {}) });
      return { ...s, messages: msgs };
    });
    const now = Date.now();
    // First update or >80ms since last flush: render immediately
    if (now - lastFlushRef.current >= 80) {
      lastFlushRef.current = now;
      setSessions([...sessionList]);
      if (streamTimerRef.current) { clearTimeout(streamTimerRef.current); streamTimerRef.current = null; }
      return;
    }
    // Within 80ms: defer — timer will pick up latest content
    if (!streamTimerRef.current) {
      streamTimerRef.current = setTimeout(() => {
        streamTimerRef.current = null;
        lastFlushRef.current = Date.now();
        setSessions([...sessionList]);
      }, 80);
    }
  }, [activeId]);

  // Flush any pending update on unmount
  useEffect(() => () => {
    if (streamTimerRef.current) clearTimeout(streamTimerRef.current);
  }, []);

  const currentSession = sessions.find(s => s.id === activeId) || null;

  return { sessions, currentSession, switchSession, newSession, addMsg, updateLastMsg };
}

// Standalone exports for non-React usage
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
