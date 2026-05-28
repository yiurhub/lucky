import React, { useState, useCallback, useEffect } from "react";
import { Box, Text, useInput } from "ink";
import { StatusBar } from "./StatusBar.js";
import { ChatView } from "./ChatView.js";
import { InputBarWithHistory } from "./InputBar.js";
import { useAgent } from "../../hooks/useAgent.js";
import { useSession, getSession } from "../../hooks/useSession.js";
import { listPersonas, setActivePersona, getActivePersona } from "../../services/persona.js";
import { loadConfig } from "../../config/index.js";

export const App: React.FC<{ initialSession?: string }> = ({ initialSession }) => {
  const { sendMessage: agentSend } = useAgent();
  const { sessions, currentSession, switchSession, newSession, addMsg, updateLastMsg } = useSession();

  // Switch to initial session on mount
  useEffect(() => {
    (async () => {
      if (initialSession) {
        const { getSession: gs, createSession: cs } = await import("../../services/session.js");
        if (!gs(initialSession)) cs(initialSession, undefined, initialSession);
        switchSession(initialSession);
      }
    })();
  }, []);
  const [input, setInput] = useState("");
  const [activePersona, setPersona] = useState<string>(() => getActivePersona()?.name || "Assistant");
  const [streaming, setStreaming] = useState(false);
  const [showThinking, setShowThinking] = useState(false);

  // Handle /commands
  const handleCommand = useCallback(async (cmd: string): Promise<string | null> => {
    const parts = cmd.slice(1).trim().split(/\s+/);
    const action = parts[0]?.toLowerCase();
    const arg = parts.slice(1).join(" ");

    switch (action) {
      case "persona": {
        const personas = listPersonas();
        if (parts[1] === "list" || !parts[1]) {
          return personas.map(p => `  ${p.id} — ${p.name}`).join("\n") || "No personas configured";
        }
        setActivePersona(parts[1]);
        setPersona(parts[1]);
        return `Persona switched to: ${parts[1]}`;
      }
      case "memory": {
        if (parts[1] === "search" || parts[1] === "add" || parts[1] === "list") {
          const { searchMemory, addMemory, listMemory } = await import("../../services/memory.js");
          if (parts[1] === "search") {
            const r = await searchMemory(arg || "");
            return r.map(m => `  [${m.id.slice(0,8)}] ${m.content.slice(0,60)}`).join("\n") || "No results";
          }
          if (parts[1] === "add") {
            await addMemory(arg, "default");
            return `Memory added: ${arg.slice(0, 60)}`;
          }
          if (parts[1] === "list") {
            const list = await listMemory(20);
            return list.map(m => `  [${m.id.slice(0,8)}] ${m.content.slice(0,60)}`).join("\n") || "No memory";
          }
        }
        return "Usage: /memory search <query> | /memory add <content> | /memory list";
      }
      case "task": {
        if (parts[1] === "list") {
          const { listAllTasks } = await import("../../services/task.js");
          const tasks = listAllTasks();
          return tasks.map(t => `  [${t.id}] ${t.status} — ${t.name}`).join("\n") || "No tasks";
        }
        if (parts[1] === "stats") {
          const { getTaskStats } = await import("../../services/task.js");
          return JSON.stringify(getTaskStats(), null, 2);
        }
        return "Usage: /task list | /task stats";
      }
      case "file": {
        if (parts[1] === "list") {
          const { listFiles } = await import("../../services/filesystem.js");
          const files = await listFiles("/", currentSession?.id);
          return files.filter(f => !f.startsWith("/.git")).join("\n") || "No files";
        }
        if (parts[1] === "read" && parts[2]) {
          // Try memfs first, then real filesystem
          const { readFile } = await import("../../services/filesystem.js");
          const content = await readFile(parts[2], currentSession?.id);
          if (content) return content;
          // Fallback to real filesystem
          try {
            const { readFileSync, existsSync } = await import("fs");
            if (existsSync(parts[2])) return readFileSync(parts[2], "utf-8");
          } catch {}
          return "File not found: " + parts[2];
        }
        return "Usage: /file list | /file read <path>";
      }
      case "skill": {
        if (parts[1] === "list") {
          const { listSkills } = await import("../../services/skill.js");
          const skills = await listSkills();
          return skills.map(s => `  ${s.name} — ${s.description}`).join("\n") || "No skills installed";
        }
        return "Usage: /skill list";
      }
      case "cron": {
        if (parts[1] === "list") {
          const { listCronJobs } = await import("../../services/cron.js");
          const jobs = await listCronJobs();
          return jobs.map(j => `  [${j.id}] ${j.name} — ${j.schedule}`).join("\n") || "No cron jobs";
        }
        return "Usage: /cron list";
      }
      case "config": {
        const { showConfig } = await import("../../services/config.js");
        await showConfig();
        return null;
      }
      case "search": {
        if (!arg) return "Usage: /search <keyword>";
        const { findFiles } = await import("../../services/filesystem.js");
        const { searchMemory } = await import("../../services/memory.js");
        const files = await findFiles(arg, currentSession?.id);
        const memory = await searchMemory(arg, 5);
        const lines: string[] = [];
        if (files.length > 0) {
          lines.push("Files:", ...files.slice(0, 5).map(f => `  ${f}`));
        }
        if (memory.length > 0) {
          lines.push("Memory:", ...memory.slice(0, 5).map(m => `  [${m.id.slice(0,8)}] ${m.content.slice(0,50)}`));
        }
        return lines.join("\n") || `No results for "${arg}"`;
      }
      case "model": {
        const { loadConfig } = await import("../../config/index.js");
        const cfg = loadConfig();
        return `Current model: ${cfg.models.default}\nProviders: ${Object.keys(cfg.models.providers).join(", ")}`;
      }
      case "new": {
        const { createSession: cs } = await import("../../services/session.js");
        const s = cs();
        switchSession(s.id);
        return `New session: ${s.id}`;
      }
      case "session": {
        if (!parts[1]) return "Usage: /session <id>";
        const { getSession: gs } = await import("../../services/session.js");
        if (!gs(parts[1])) {
          const { createSession: cs } = await import("../../services/session.js");
          cs(parts[1], undefined, parts[1]);
        }
        switchSession(parts[1]);
        return `Switched to: ${parts[1]}`;
      }
      case "help":
        return "Commands: /persona /memory /task /file /skill /cron /search /config /model /new /session /help /quit";
      case "quit":
      case "exit":
        process.exit(0);
      default:
        return `Unknown: /${action}. Try /help`;
    }
  }, [currentSession?.id]);

  // Keyboard shortcuts
  useInput((inputChar, key) => {
    if (key.ctrl && inputChar === "c") { process.exit(0); }
    if (key.ctrl && inputChar === "n") { newSession(); }
    if (key.ctrl && inputChar === "o") { setShowThinking(s => !s); }
  });

  const handleSend = useCallback(async (message: string) => {
    const text = message.trim();
    if (!text) return;

    const userMsg = { id: crypto.randomUUID(), role: "user" as const, content: text };
    addMsg(userMsg);
    setInput("");
    setStreaming(true);

    // Add empty assistant message placeholder for streaming
    const assistantId = crypto.randomUUID();
    const assistantMsg = { id: assistantId, role: "assistant" as const, content: "" };
    addMsg(assistantMsg);

    try {
      if (text.startsWith("/")) {
        const result = await handleCommand(text);
        updateLastMsg(assistantId, result || "(command executed)");
      } else {
        // Streaming: read tokens one by one and update the message
        const { invoke } = await import("../../agents/index.js");
        const sid = currentSession?.id || "main";
        let fullResp = "";
        const toolCalls: any[] = [];
        const toolResults: any[] = [];
        let thinking = "";
        for await (const token of await invoke(text, { sessionId: sid, streaming: true })) {
          if (typeof token === "string") {
            fullResp += token;
            updateLastMsg(assistantId, fullResp, { toolCalls, toolResults, thinking });
          } else if ((token as any).type === "tool_start") {
            toolCalls.push({ tool: (token as any).name, args: (token as any).input || {} });
            updateLastMsg(assistantId, fullResp, { toolCalls, toolResults, thinking });
          } else if ((token as any).type === "tool_end") {
            const out = (token as any).output;
            toolResults.push({ output: typeof out === "string" ? out : String(out || "") });
            updateLastMsg(assistantId, fullResp, { toolCalls, toolResults, thinking });
          } else if ((token as any).type === "thinking") {
            thinking += (token as any).content;
            updateLastMsg(assistantId, fullResp, { toolCalls, toolResults, thinking });
          }
        }
      }
    } catch (e: any) {
      updateLastMsg(assistantId, `Error: ${e.message}`);
    } finally {
      setStreaming(false);
    }
  }, [addMsg, updateLastMsg, currentSession?.id, handleCommand]);

  return (
    <Box flexDirection="column" width="100%">
      <StatusBar
        model={loadConfig().models.default}
        sessionId={currentSession?.id || ""}
        sandboxStatus="●"
        personaName={activePersona}
        namespaceDir={currentSession?.id ? `/home/user/sandbox/${currentSession.id}` : undefined}
      />
      <Box flexDirection="column" marginTop={1}>
        <ChatView
          messages={currentSession?.messages || []}
          streaming={streaming}
          personaName={activePersona}
          showThinking={showThinking}
        />
        <InputBarWithHistory value={input} onChange={setInput} onSubmit={handleSend} sessionId={currentSession?.id || "main"} />
      </Box>
    </Box>
  );
};
