import { useState, useCallback } from "react";
import { getSession as getSessionFromStore, createSession as createSessionInStore, addMessage, setActiveSession, listSessions } from "@/services/session.js";

function deserializeMsg(m: any): { id: string; role: "user" | "assistant"; content: string } {
  if (!m?.id?.[2]) return { id: crypto.randomUUID(), role: "assistant", content: "" };
  const role = m.id[2] === "HumanMessage" ? "user" : "assistant";
  return { id: crypto.randomUUID(), role, content: m.kwargs?.content || "" };
}

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolCalls?: Array<{ tool: string; args: Record<string, any> }>;
  toolResults?: Array<{ output: string }>;
  thinking?: string;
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
    messages: (full?.messages || []).map((m: any) => deserializeMsg(m)),
  });
}
if (sessionList.length === 0) {
  const s = createSessionInStore("main", undefined, "main");
  sessionList = [{ id: s.id, name: s.id, messages: [], createdAt: s.createdAt }];
}
let currentId: string = sessionList[0].id;

export function useSession(): SessionHook {
  const [sessions, setSessions] = useState<Session[]>(sessionList);
  const [activeId, setActiveId] = useState<string | null>(currentId);

  const switchSession = useCallback((id: string) => {
    const s = getSessionFromStore(id);
    if (!s) return;
    currentId = id;
    setActiveId(id);
    setActiveSession(id);
  }, []);

  const newSession = useCallback(() => {
    const s = createSessionInStore();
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

  const updateLastMsg = useCallback((msgId: string, content: string, extra?: any) => {
    const sid = currentId || "main";
    sessionList = sessionList.map(s => {
      if (s.id !== sid) return s;
      const msgs = s.messages.map(m => m.id === msgId ? { ...m, content, ...(extra || {}) } : m);
      if (!msgs.find(m => m.id === msgId)) msgs.push({ id: msgId, role: "assistant", content, ...(extra || {}) });
      return { ...s, messages: msgs };
    });
    setSessions([...sessionList]);
  }, [activeId]);

  const currentSession = sessions.find(s => s.id === activeId) || null;

  return { sessions, currentSession, switchSession, newSession, addMsg, updateLastMsg };
}

// Standalone exports for non-React usage
export function getSession(id: string): Session | undefined {
  return sessionList.find(s => s.id === id);
}
export async function createNewSession(name?: string): Promise<string> {
  const { createSession: cs } = await import("@/services/session.js");
  const s = cs(name);
  return s.id;
}
export function getCurrentSession(id: string) {
  return sessionList.find(s => s.id === id);
}
