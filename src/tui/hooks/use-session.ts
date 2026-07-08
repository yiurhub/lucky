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
  loaded: boolean;
  switchSession: (id: string) => Promise<void>;
  newSession: () => Promise<void>;
}

export function useSession(): SessionHook {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeId, setActiveId] = useState<string | null>("main");
  const [loaded, setLoaded] = useState(false);

  // Load persisted sessions on mount. Bootstrap guarantees "main"
  // exists, so it is the safe initial value while listSessions is
  // in flight.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const metas = await listSessions();
      if (cancelled) return;
      const list = metas.map((m) => ({ id: m.id, name: m.id, createdAt: m.createdAt }));
      setSessions(list);
      setActiveId((prev) => prev ?? list.find((s) => s.id === "main")?.id ?? list[0]?.id ?? "main");
      setLoaded(true);
    })();
    return () => { cancelled = true; };
  }, []);

  // Track new sessions created by cron/task results.
  useEffect(() => {
    const handler = async (payload: { sessionId: string }) => {
      const { sessionId } = payload;
      setSessions((prev) => {
        if (prev.find((s) => s.id === sessionId)) return prev;
        // Create on demand; avoid awaiting in the setState updater.
        void createSessionInStore(sessionId).then((s) => {
          setSessions((p) => p.find((x) => x.id === s.id) ? p : [{ id: s.id, name: s.id, createdAt: s.createdAt }, ...p]);
        });
        return prev;
      });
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
    setActiveId(id);
    setActiveSession(id);
    setSessions((prev) => prev.find((x) => x.id === id) ? prev : [{ id, name: id, createdAt: s.config?.createdAt || Date.now() }, ...prev]);
  }, []);

  const newSession = useCallback(async (): Promise<void> => {
    const s = await createSessionInStore(crypto.randomUUID());
    const sess: Session = { id: s.id, name: s.id, createdAt: s.createdAt };
    setSessions((prev) => [sess, ...prev]);
    setActiveId(s.id);
  }, []);

  const currentSession = sessions.find((s) => s.id === activeId) || null;
  return { sessions, currentSession, loaded, switchSession, newSession };
}

// Backward-compatible standalone helpers — kept as no-op module-level
// accessors. The hook owns the live state now; the TUI reads through
// the hook. These remain for any external code that imported them.
export function getSession(_id: string): undefined {
  return undefined;
}

export async function createNewSession(name?: string): Promise<string> {
  const { createSession: cs } = await import("@/services/sessions.js");
  const s = await cs(name || crypto.randomUUID());
  return s.id;
}

export function getCurrentSession(_id: string): undefined {
  return undefined;
}

/** Deserialize LangChain messages into ThreadMessageLike for historical display */
export function deserializeAll(raw: any[]) {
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