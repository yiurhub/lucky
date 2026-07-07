import { useCallback } from "react";
import { getPluginCommands } from "@/services/commands.js";

/** 所有可用命令（供 InputArea 补全 和 App 建议列表），从本文件 switch case 派生 */
export const COMMANDS = [
  "/help",
  "/persona list",
  "/memory search",
  "/memory add",
  "/memory list",
  "/task list",
  "/task stats",
  "/file list",
  "/file read",
  "/skill list",
  "/cron list",
  "/search",
  "/config",
  "/model",
  "/new",
  "/session",
  "/quit",
];

/** Builtin slash prefixes above + plugin-contributed /<name> commands.
 *  Called at render so newly-registered plugin commands show up with no
 *  reload; builtin wins on exact-name collision. */
export function getCommands(): string[] {
  const merged = [...COMMANDS];
  const seen = new Set(COMMANDS);
  for (const c of getPluginCommands()) {
    const slug = `/${c.name}`;
    if (!seen.has(slug)) { merged.push(slug); seen.add(slug); }
  }
  return merged;
}

export interface CommandHandlerOptions {
  sessionId: string;
  onSwitchSession?: (id: string) => void;
  onNewSession?: () => void;
  onPersonaChange?: (name: string) => void;
}

export interface CommandResult {
  handled: boolean;
  /** Displayed inline as an assistant message (builtin /commands). */
  result?: string;
  /** Sent as the next user message to the agent (plugin /commands — the
   *  command body becomes the prompt, Claude Code `/` semantics). */
  prompt?: string;
}

export function useCommandHandler(options: CommandHandlerOptions) {
  return useCallback(
    async (cmd: string): Promise<CommandResult> => {
      const parts = cmd.slice(1).trim().split(/\s+/);
      const action = parts[0]?.toLowerCase();
      const arg = parts.slice(1).join(" ");

      switch (action) {
        case "persona": {
          const { listPersonas, setActivePersona } = await import("@/services/persona.js");
          const personas = listPersonas();
          if (parts[1] === "list" || !parts[1]) {
            return { handled: true, result: personas.map((p) => `  ${p.id} -- ${p.name}`).join("\n") || "No personas configured" };
          }
          setActivePersona(parts[1]);
          options.onPersonaChange?.(parts[1]);
          return { handled: true, result: `Persona switched to: ${parts[1]}` };
        }
        case "memory": {
          if (parts[1] === "search" || parts[1] === "add" || parts[1] === "list") {
            const { getActiveProvider } = await import("@/services/providers/memory-provider.js");
            const p = getActiveProvider();
            if (!p) return { handled: true, result: "No memory plugin installed. Run `lucky plugin install <name>`." };
            const ctx = { sessionId: options.sessionId || "main" };
            if (parts[1] === "search") {
              if (!p.searchMemory) return { handled: true, result: "Active memory plugin doesn't support search." };
              const { results: r } = await p.searchMemory(ctx, arg || "");
              return { handled: true, result: r.map((m) => `  [${m.id.slice(0, 8)}] ${m.memory.slice(0, 60)}`).join("\n") || "No results" };
            }
            if (parts[1] === "add") {
              if (!p.addMemory) return { handled: true, result: "Active memory plugin doesn't support add." };
              await p.addMemory(ctx, arg);
              return { handled: true, result: `Memory added: ${arg.slice(0, 60)}` };
            }
            if (parts[1] === "list") {
              if (!p.listMemory) return { handled: true, result: "Active memory plugin doesn't support list." };
              const { results: list } = await p.listMemory(ctx, 20);
              return { handled: true, result: list.map((m) => `  [${m.id.slice(0, 8)}] ${m.memory.slice(0, 60)}`).join("\n") || "No memory" };
            }
          }
          return { handled: true, result: "Usage: /memory search <query> | /memory add <content> | /memory list" };
        }
        case "task": {
          if (parts[1] === "list") {
            const { listAllTasks } = await import("@/services/task.js");
            const tasks = await listAllTasks();
            return { handled: true, result: tasks.map((t: any) => `  [${t.id}] ${t.status} -- ${t.name}`).join("\n") || "No tasks" };
          }
          if (parts[1] === "stats") {
            const { getTaskStats } = await import("@/services/task.js");
            return { handled: true, result: JSON.stringify(getTaskStats(), null, 2) };
          }
          return { handled: true, result: "Usage: /task list | /task stats" };
        }
        case "file": {
          if (parts[1] === "list") {
            const { listFiles } = await import("@/services/filesystem.js");
            const files = await listFiles("/");
            return { handled: true, result: files.filter((f: string) => !f.startsWith("/.git")).join("\n") || "No files" };
          }
          if (parts[1] === "read" && parts[2]) {
            const { readFile } = await import("@/services/filesystem.js");
            const content = await readFile(parts[2], options.sessionId || "main") as string;
            if (content) return { handled: true, result: content };
            try {
              const { readFileSync, existsSync } = await import("fs");
              if (existsSync(parts[2])) return { handled: true, result: readFileSync(parts[2], "utf-8") };
            } catch {}
            return { handled: true, result: "File not found: " + parts[2] };
          }
          return { handled: true, result: "Usage: /file list | /file read <path>" };
        }
        case "skill": {
          if (parts[1] === "list") {
            const { list } = await import("@/services/skill.js");
            const skills = await list();
            return { handled: true, result: skills.map((s: any) => `  ${s.name} -- ${s.description}`).join("\n") || "No skills installed" };
          }
          return { handled: true, result: "Usage: /skill list" };
        }
        case "cron": {
          if (parts[1] === "list") {
            const { listCronJobs } = await import("@/services/cron.js");
            const jobs = await listCronJobs();
            return { handled: true, result: jobs.map((j: any) => `  [${j.id}] ${j.name} -- ${j.cron}`).join("\n") || "No cron jobs" };
          }
          return { handled: true, result: "Usage: /cron list" };
        }
        case "config": {
          const { showConfig } = await import("@/services/config.js");
          await showConfig();
          return { handled: true };
        }
        case "search": {
          if (!arg) return { handled: true, result: "Usage: /search <keyword>" };
          const { findFiles } = await import("@/services/filesystem.js");
          const { getActiveProvider } = await import("@/services/providers/memory-provider.js");
          const files = await findFiles(arg);
          const lines: string[] = [];
          if (files.length > 0) {
            lines.push("Files:", ...files.slice(0, 5).map((f: string) => `  ${f}`));
          }
          const p = getActiveProvider();
          if (p?.searchMemory) {
            const { results: memory } = await p.searchMemory({ sessionId: options.sessionId || "main" }, arg, 5);
            if (memory.length > 0) {
              lines.push("Memory:", ...memory.slice(0, 5).map((m) => `  [${m.id.slice(0, 8)}] ${m.memory.slice(0, 50)}`));
            }
          }
          return { handled: true, result: lines.join("\n") || `No results for "${arg}"` };
        }
        case "model": {
          const { loadConfig } = await import("@/config/index.js");
          const cfg = loadConfig();
          return { handled: true, result: `Current model: ${cfg.defaults?.model?.primary || ""}\nProviders: ${Object.keys((cfg as any).models.providers).join(", ")}` };
        }
        case "new": {
          options.onNewSession?.();
          return { handled: true };
        }
        case "session": {
          if (!parts[1]) return { handled: true, result: "Usage: /session <id>" };
          const { getSession: gs } = await import("@/services/sessions.js");
          if (!gs(parts[1])) {
            const { createSession: cs } = await import("@/services/sessions.js");
            cs(parts[1]);
          }
          options.onSwitchSession?.(parts[1]);
          return { handled: true };
        }
        case "help":
          return { handled: true, result: "Commands: /persona /memory /task /file /skill /cron /search /config /model /new /session /help /quit" };
        case "quit":
        case "exit":
          process.exit(0);
        default: {
          const { getPluginCommand } = await import("@/services/commands.js");
          const cmd = getPluginCommand(action);
          if (cmd) return { handled: true, prompt: cmd.body };
          return { handled: true, result: `Unknown: /${action}. Try /help` };
        }
      }
    },
    [options.sessionId, options.onSwitchSession, options.onNewSession, options.onPersonaChange],
  );
}
