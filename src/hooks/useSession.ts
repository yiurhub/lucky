import { useState, useCallback } from "react";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import { homedir } from "os";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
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
  addMessage: (msg: Message) => void;
  updateLastMessage: (msgId: string, content: string) => void;
}

const SESSIONS_DIR = join(homedir(), ".lucky", "sessions");
const SESSIONS_FILE = join(SESSIONS_DIR, "sessions.json");

function loadSessions(): Session[] {
  try {
    if (existsSync(SESSIONS_FILE)) {
      return JSON.parse(readFileSync(SESSIONS_FILE, "utf-8"));
    }
  } catch { /* ignore */ }
  return [];
}

function saveSessions(list: Session[]): void {
  if (!existsSync(SESSIONS_DIR)) mkdirSync(SESSIONS_DIR, { recursive: true });
  writeFileSync(SESSIONS_FILE, JSON.stringify(list, null, 2));
}

let sessionList: Session[] = loadSessions();
let currentId: string | null = sessionList[0]?.id || null;

// Auto-create "main" session if none exist
if (sessionList.length === 0) {
  const s: Session = { id: "main", name: "main", messages: [], createdAt: Date.now() };
  sessionList = [s];
  currentId = s.id;
  saveSessions(sessionList);
}

export function useSession(): SessionHook {
  const [sessions, setSessions] = useState<Session[]>(sessionList);
  const [activeId, setActiveId] = useState<string | null>(currentId);

  const switchSession = useCallback((id: string) => {
    currentId = id;
    setActiveId(id);
  }, []);

  const newSession = useCallback(() => {
    const s: Session = {
      id: crypto.randomUUID(),
      name: `Session ${sessionList.length + 1}`,
      messages: [],
      createdAt: Date.now(),
    };
    sessionList = [s, ...sessionList];
    saveSessions(sessionList);
    setSessions([...sessionList]);
    currentId = s.id;
    setActiveId(s.id);
  }, []);

  const addMessage = useCallback((msg: Message) => {
    sessionList = sessionList.map(s =>
      s.id === activeId ? { ...s, messages: [...s.messages, msg] } : s
    );
    saveSessions(sessionList);
    setSessions([...sessionList]);
  }, [activeId]);

  const updateLastMessage = useCallback((msgId: string, content: string) => {
    sessionList = sessionList.map(s => {
      if (s.id !== activeId) return s;
      const msgs = s.messages.map(m =>
        m.id === msgId ? { ...m, content } : m
      );
      if (!msgs.find(m => m.id === msgId)) {
        msgs.push({ id: msgId, role: "assistant" as const, content });
      }
      return { ...s, messages: msgs };
    });
    saveSessions(sessionList);
    setSessions([...sessionList]);
  }, [activeId]);

  const currentSession = sessions.find(s => s.id === activeId) || null;

  return { sessions, currentSession, switchSession, newSession, addMessage, updateLastMessage };
}

export function getSession(id: string): Session | undefined {
  return sessionList.find(s => s.id === id);
}

export function createSession(name?: string): string {
  const s: Session = {
    id: crypto.randomUUID(),
    name: name || `Session ${sessionList.length + 1}`,
    messages: [],
    createdAt: Date.now(),
  };
  sessionList = [s, ...sessionList];
  saveSessions(sessionList);
  currentId = s.id;
  return s.id;
}

/** Module-level: add a message to a session and persist */
export function addMessageToSession(sessionId: string, msg: Message): void {
  sessionList = sessionList.map(s =>
    s.id === sessionId ? { ...s, messages: [...s.messages, msg] } : s
  );
  saveSessions(sessionList);
}
