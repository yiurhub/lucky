import React, { useState, useCallback } from "react";
import { Box, Text, useInput } from "ink";
import { StatusBar } from "./StatusBar.js";
import { ChatView } from "./ChatView.js";
import { InputBarWithHistory } from "./InputBar.js";
import { useAgent } from "../../hooks/useAgent.js";
import { useSession, getSession } from "../../hooks/useSession.js";
import { listPersonas, setActivePersona } from "../../services/persona.js";
import { loadConfig } from "../../config/index.js";

export const App: React.FC = () => {
  const { sendMessage: agentSend } = useAgent();
  const { sessions, currentSession, switchSession, newSession, addMessage, updateLastMessage } = useSession();
  const [input, setInput] = useState("");
  const [activePersona, setPersona] = useState<string>("LUCKY");
  const [streaming, setStreaming] = useState(false);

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
          const { searchMemory, addMemory, listMemories } = await import("../../services/memory.js");
          if (parts[1] === "search") {
            const r = await searchMemory(arg || "");
            return r.map(m => `  [${m.id.slice(0,8)}] ${m.content.slice(0,60)}`).join("\n") || "No results";
          }
          if (parts[1] === "add") {
            await addMemory(arg, "default");
            return `Memory added: ${arg.slice(0, 60)}`;
          }
          if (parts[1] === "list") {
            const list = await listMemories(20);
            return list.map(m => `  [${m.id.slice(0,8)}] ${m.content.slice(0,60)}`).join("\n") || "No memories";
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
        const memories = await searchMemory(arg, 5);
        const lines: string[] = [];
        if (files.length > 0) {
          lines.push("Files:", ...files.slice(0, 5).map(f => `  ${f}`));
        }
        if (memories.length > 0) {
          lines.push("Memories:", ...memories.slice(0, 5).map(m => `  [${m.id.slice(0,8)}] ${m.content.slice(0,50)}`));
        }
        return lines.join("\n") || `No results for "${arg}"`;
      }
      case "model": {
        const { loadConfig } = await import("../../config/index.js");
        const cfg = loadConfig();
        return `Current model: ${cfg.models.default}\nProviders: ${Object.keys(cfg.models.providers).join(", ")}`;
      }
      case "help":
        return "Commands: /persona /memory /task /file /skill /cron /search /config /model /help /quit";
      case "quit":
      case "exit":
        process.exit(0);
      default:
        return `Unknown: /${action}. Try /help`;
    }
  }, [currentSession?.id]);

  // Keyboard shortcuts
  useInput((inputChar, key) => {
    if (key.ctrl && inputChar === "c") process.exit(0);
    if (key.ctrl && inputChar === "n") newSession();
  });

  const handleSend = useCallback(async (message: string) => {
    const text = message.trim();
    if (!text) return;

    const userMsg = { id: crypto.randomUUID(), role: "user" as const, content: text };
    addMessage(userMsg);
    setInput("");
    setStreaming(true);

    // Add empty assistant message placeholder for streaming
    const assistantId = crypto.randomUUID();
    const assistantMsg = { id: assistantId, role: "assistant" as const, content: "" };
    addMessage(assistantMsg);

    try {
      if (text.startsWith("/")) {
        const result = await handleCommand(text);
        updateLastMessage(assistantId, result || "(command executed)");
      } else {
        // Streaming: read tokens one by one and update the message
        const { streamMessage } = await import("../../agents/index.js");
        // Build history: all previous messages except the just-added user msg
        const sid = currentSession?.id || "main";
        const allMsgs = getSession(sid)?.messages || [];
        const history = allMsgs
          .filter(m => m.content)
          .slice(0, -1)
          .map(m => ({ role: m.role as "user" | "assistant", content: m.content }));
        let fullResp = "";
        for await (const token of streamMessage(text, { sessionId: sid, history })) {
          fullResp += token;
          updateLastMessage(assistantId, fullResp);
        }
      }
    } catch (e: any) {
      updateLastMessage(assistantId, `Error: ${e.message}`);
    } finally {
      setStreaming(false);
    }
  }, [addMessage, updateLastMessage, currentSession?.id, handleCommand]);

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
        />
        <InputBarWithHistory value={input} onChange={setInput} onSubmit={handleSend} />
      </Box>
      <Box marginTop={0}>
        <Text dimColor>Ctrl+N session | Ctrl+C quit | /help commands</Text>
      </Box>
    </Box>
  );
};
