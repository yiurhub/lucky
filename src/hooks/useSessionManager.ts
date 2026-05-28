import { useState, useEffect, useCallback } from "react";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "../config/index.js";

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

interface UseSessionReturn {
  sessions: Session[];
  currentSession: Session | null;
  switchSession: (id: string) => void;
  newSession: () => void;
  closeSession: (id: string) => void;
}

const SESSIONS_FILE = join(getLuckyDir(), "sessions.json");

export function useSession(): UseSessionReturn {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);

  useEffect(() => {
    loadSessions();
  }, []);

  const loadSessions = () => {
    if (existsSync(SESSIONS_FILE)) {
      const data = JSON.parse(readFileSync(SESSIONS_FILE, "utf-8"));
      setSessions(data);
      if (data.length > 0) {
        setCurrentSessionId(data[0].id);
      }
    }
  };

  const saveSessions = (sessions: Session[]) => {
    writeFileSync(SESSIONS_FILE, JSON.stringify(sessions, null, 2));
  };

  const currentSession = sessions.find((s) => s.id === currentSessionId) || null;

  const switchSession = useCallback((id: string) => {
    setCurrentSessionId(id);
  }, []);

  const newSession = useCallback(() => {
    const session: Session = {
      id: crypto.randomUUID(),
      name: `session_${Date.now()}`,
      messages: [],
      createdAt: Date.now(),
    };

    setSessions((prev) => {
      const updated = [session, ...prev];
      saveSessions(updated);
      return updated;
    });

    setCurrentSessionId(session.id);
  }, []);

  const closeSession = useCallback((id: string) => {
    setSessions((prev) => {
      const updated = prev.filter((s) => s.id !== id);
      saveSessions(updated);
      return updated;
    });

    if (currentSessionId === id) {
      setCurrentSessionId(sessions.length > 1 ? sessions[0].id : null);
    }
  }, [currentSessionId, sessions]);

  return { sessions, currentSession, switchSession, newSession, closeSession };
}