import { useState, useCallback, useEffect } from "react";
import { getSession as getSessionFromStore, createSession as createSessionInStore, setActiveSession, listSessions } from "@/services/sessions.js";
import { bus, EVENTS } from "@/services/events.js";

interface Session {
  id: string;
  name: string;
  createdAt: number;
}

interface SessionHook {
  sessions: Session[];
  currentSession: Session | null;
  switchSession: (id: string) => void;
  newSession: () => void;
}

// Load persisted sessions on startup. `main` is guaranteed to exist
// by initCoreServices() (see services/bootstrap.ts step 1b), which
// always runs before the TUI module is imported. We just read — no
// imperative creation here, that responsibility lives in one place.
let sessionList: Session[] = [];
let currentId: string = "main";
void (async () => {
  const metas = await listSessions();
  sessionList = metas.map((m) => ({ id: m.id, name: m.id, createdAt: m.createdAt }));
  currentId = sessionList.find((s) => s.id === "main")?.id ?? sessionList[0]?.id ?? "main";
})();

export function useSession(): SessionHook {
  const [sessions, setSessions] = useState<Session[]>(sessionList);
  const [activeId, setActiveId] = useState<string | null>(currentId);

  // Listen for cron/task results — track session existence for the list
  useEffect(() => {
    const handler = async (payload: { sessionId: string; userMsg: any; assistantMsg: any }) => {
      const { sessionId } = payload;
      // Ensure session exists in the list
      if (!sessionList.find((s) => s.id === sessionId)) {
        const s = await createSessionInStore(sessionId);
        sessionList = [...sessionList, { id: s.id, name: s.id, createdAt: s.createdAt }];
        setSessions([...sessionList]);
      }
    };
    bus.on(EVENTS.CRON_RESULT, handler);
    bus.on(EVENTS.TASK_RESULT, handler);
    return () => {
      bus.off(EVENTS.CRON_RESULT, handler);
      bus.off(EVENTS.TASK_RESULT, handler);
    };
  }, []);

  const switchSession = useCallback(async (id: string) => {
    const s = await getSessionFromStore(id);
    if (!s) return;
    currentId = id;
    setActiveId(id);
    setActiveSession(id);
    // Ensure session exists in the list
    const existing = sessionList.find((sess) => sess.id === id);
    if (!existing) {
      sessionList = [
        { id, name: id, createdAt: s.config?.createdAt || Date.now() },
        ...sessionList,
      ];
    }
    setSessions([...sessionList]);
  }, []);

  const newSession = useCallback(async () => {
    const s = await createSessionInStore(crypto.randomUUID());
    const sess: Session = {
      id: s.id,
      name: s.id,
      createdAt: s.createdAt,
    };
    sessionList = [sess, ...sessionList];
    setSessions([...sessionList]);
    currentId = s.id;
    setActiveId(s.id);
  }, []);

  const currentSession = sessions.find((s) => s.id === activeId) || null;

  return { sessions, currentSession, switchSession, newSession };
}

// Standalone exports for non-React usage
export function getSession(id: string): Session | undefined {
  return sessionList.find((s) => s.id === id);
}

export async function createNewSession(name?: string): Promise<string> {
  const { createSession: cs } = await import("@/services/sessions.js");
  const s = await cs(name || crypto.randomUUID());
  return s.id;
}

export function getCurrentSession(id: string) {
  return sessionList.find((s) => s.id === id);
}

/** Deserialize LangChain messages into ThreadMessageLike for historical display */
export function deserializeAll(raw: any[]) {
  // Re-exported for backward compatibility
  const msgs = [];
  for (let i = 0; i < raw.length; i++) {
    const m = raw[i];
    if (!m?.id?.[2]) continue;
    const type = m.id[2] as string;
    const content = m.kwargs?.content || "";

    const extractText = (c: any): string => {
      if (typeof c === "string") return c;
      if (Array.isArray(c))
        return c
          .filter((b: any) => b.type === "text")
          .map((b: any) => b.text)
          .join("");
      return String(c || "");
    };

    if (type === "HumanMessage") {
      msgs.push({ id: crypto.randomUUID(), role: "user", content: extractText(content) });
    } else if (type === "AIMessage") {
      const text = extractText(content);
      const toolCalls = m.kwargs?.tool_calls?.map((tc: any) => ({
        tool: tc.name,
        args: tc.args || {},
      }));
      const toolResults: Array<{ output: string }> = [];
      let j = i + 1;
      while (j < raw.length && raw[j]?.id?.[2] === "ToolMessage") {
        toolResults.push({ output: extractText(raw[j].kwargs?.content || "") });
        j++;
      }
      msgs.push({
        id: crypto.randomUUID(),
        role: "assistant",
        content: text,
        toolCalls,
        toolResults: toolResults.length ? toolResults : undefined,
      });
      i = j - 1;
    } else if (type === "SystemMessage") {
      msgs.push({ id: crypto.randomUUID(), role: "assistant", content: extractText(content) });
    }
  }
  return msgs;
}
