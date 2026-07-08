import { useCallback } from "react";
import { getPluginCommand, renderCommandBody } from "@/services/commands.js";

/** Backward-compatible flat command list, re-exported from the structured
 *  registry (`commands-registry.ts`) which is now the single display truth. */
export { getCommands } from "../commands-registry.js";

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
      // Strip any leading `/` from the action so `//memory list` (which
      // the input autocomplete can produce on edge cases) is treated the
      // same as `/memory list`.
      const action = parts[0]?.toLowerCase().replace(/^\/+/, "");
      const arg = parts.slice(1).join(" ");

      switch (action) {
        case "persona": {
          if (!parts[1]) {
            const { openPicker } = await import("../picker-store.js");
            openPicker("persona");
            return { handled: true };
          }
          if (parts[1] === "list") {
            const { listPersonas } = await import("@/services/persona.js");
            return { handled: true, result: listPersonas().map((p) => `  ${p.id} -- ${p.name}`).join("\n") || "No personas configured" };
          }
          const { setActivePersona } = await import("@/services/persona.js");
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
        // `/file` removed — dev shortcut for listing/reading files without
        // going through the agent. Was unused; the agent's `read`/`find`
        // tools cover the same need.
        case "skill": {
          if (!parts[1]) {
            const { openPicker } = await import("../picker-store.js");
            openPicker("skill");
            return { handled: true };
          }
          if (parts[1] === "list") {
            const { list } = await import("@/services/skill.js");
            const skills = await list();
            return { handled: true, result: skills.map((s: any) => `  ${s.name} -- ${s.description}`).join("\n") || "No skills installed" };
          }
          if (parts[1] === "info" && parts[2]) {
            const { get } = await import("@/services/skill.js");
            const s = await get(parts[2]);
            if (!s) return { handled: true, result: `Skill "${parts[2]}" not found` };
            return { handled: true, result: `${s.name}\n  ${s.description}\n  origin: ${s.origin}\n  path: ${s.path}` };
          }
          return { handled: true, result: "Usage: /skill list | /skill info <name>" };
        }
        case "cron": {
          if (!parts[1]) {
            const { openPicker } = await import("../picker-store.js");
            openPicker("cron");
            return { handled: true };
          }
          if (parts[1] === "list") {
            const { listCronJobs } = await import("@/services/cron.js");
            const jobs = await listCronJobs();
            return { handled: true, result: jobs.map((j: any) => `  [${j.id}] ${j.name} -- ${j.cron}`).join("\n") || "No cron jobs" };
          }
          if (parts[1] === "info" && parts[2]) {
            const { getCronJob } = await import("@/services/cron.js");
            const j = getCronJob(parts[2]);
            if (!j) return { handled: true, result: `Cron job "${parts[2]}" not found` };
            return { handled: true, result: `${j.name}\n  cron: ${j.cron}\n  enabled: ${j.enabled}\n  session: ${j.sessionId}\n  task: ${j.task}` };
          }
          return { handled: true, result: "Usage: /cron list | /cron info <id>" };
        }
        case "config": {
          const { showConfig } = await import("@/services/config.js");
          await showConfig();
          return { handled: true };
        }
        case "model": {
          const { openPicker } = await import("../picker-store.js");
          openPicker("model");
          return { handled: true };
        }
        case "mode": {
          const { openPicker } = await import("../picker-store.js");
          openPicker("mode");
          return { handled: true };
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
        case "plugin": {
          if (!parts[1]) {
            const { openPicker } = await import("../picker-store.js");
            openPicker("plugin");
            return { handled: true };
          }
          const sub = parts[1];
          if (sub === "marketplace") {
            const { addMarketplace, removeMarketplace, listMarketplaces } = await import("@/services/plugin-marketplace.js");
            const msub = parts[2];
            if (msub === "add" && parts[3]) {
              const r = await addMarketplace(parts.slice(3).join(" "));
              return { handled: true, result: r.ok ? `Added marketplace "${r.name ?? r.id}" (${r.plugins ?? 0} plugins)` : `Add failed: ${r.error}` };
            }
            if (msub === "remove" && parts[3]) {
              const r = removeMarketplace(parts[3]);
              return { handled: true, result: r.ok ? `Removed marketplace "${parts[3]}"` : `Remove failed: ${r.error}` };
            }
            if (msub === "list" || !msub) {
              const mks = listMarketplaces();
              return { handled: true, result: mks.length ? mks.map((m) => `  ${m.id} — ${m.name} (${m.pluginCount} plugins)`).join("\n") : "No marketplaces added" };
            }
            return { handled: true, result: "Usage: /plugin marketplace add <repo> | remove <id> | list" };
          }
          const { list, install, uninstall } = await import("@/services/plugin-install.js");
          if (sub === "install" && parts[2]) {
            const r = await install(parts.slice(2).join(" "));
            return { handled: true, result: r.ok ? `Installed "${r.plugin?.name}" [${r.plugin?.provides.join(", ") || "?"}]` : `Install failed: ${r.error}` };
          }
          if (sub === "uninstall" && parts[2]) {
            const r = await uninstall(parts[2]);
            return { handled: true, result: r.ok ? `Uninstalled "${parts[2]}"` : `Uninstall failed: ${r.error}` };
          }
          if (sub === "list" || !sub) {
            const plugins = list();
            return { handled: true, result: plugins.length ? plugins.map((p) => `  ${p.name} (${p.version}) [${p.provides.join(", ")}]`).join("\n") : "No plugins installed" };
          }
          if (sub === "info" && parts[2]) {
            const plugins = list();
            const p = plugins.find((x) => x.name === parts[2]);
            if (!p) return { handled: true, result: `Plugin "${parts[2]}" not found` };
            return { handled: true, result: `${p.name} (${p.version})\n  provides: ${p.provides.join(", ")}\n  source: ${p.source}\n  path: ${p.path}${p.description ? "\n  " + p.description : ""}` };
          }
          return { handled: true, result: "Usage: /plugin install <src> | list | uninstall <name> | info <name> | marketplace add <repo> | remove <id> | list" };
        }
        case "help": {
          const { getCommandDefs } = await import("../commands-registry.js");
          const defs = getCommandDefs();
          return {
            handled: true,
            result: defs.map((d) => {
              const subs = d.subcommands?.map((s) => `  /${d.name.slice(1)} ${s.name}  ${s.description}`).join("\n") ?? "";
              return `/${d.name.slice(1)}  ${d.description}${subs ? "\n" + subs : ""}`;
            }).join("\n"),
          };
        }
        case "agents": {
          // Open the Agents picker (picker-store). Same pattern as
          // /model and /mode — user can Esc to close.
          const { openPicker } = await import("../picker-store.js");
          openPicker("agents");
          return { handled: true };
        }
        case "tasks": {
          // Open the Tasks picker (picker-store). Same pattern as
          // /model and /mode — user can Esc to close.
          const { openPicker } = await import("../picker-store.js");
          openPicker("tasks");
          return { handled: true };
        }
        case "watch": {
          // `/watch <name>` opens the split-pane monitor on a registered
          // agent. `/unwatch` (or `/watch` with no arg) closes it.
          const { watch, unwatch } = await import("../hooks/use-split.js");
          if (!parts[1]) { unwatch(); return { handled: true, result: "Monitor closed" }; }
          const { getAgent } = await import("@/agents/registry.js");
          if (!getAgent(parts[1])) return { handled: true, result: `No agent "${parts[1]}". /agents to list.` };
          watch(parts[1]);
          return { handled: true, result: `Watching @${parts[1]}` };
        }
        case "unwatch": {
          const { unwatch } = await import("../hooks/use-split.js");
          unwatch();
          return { handled: true, result: "Monitor closed" };
        }
        // Multi-level commands open CommandSubPicker. The picker lists
        // the parent's subcommands; selecting one dispatches the full
        // `/parent sub` text through onRun (the same handleCommand the
        // slash command would have called directly).
        // (No longer needed — /memory opens its picker via the explicit
        // `memory` case above; /persona /skill /cron /plugin open their
        // data pickers from their own cases. Dead fall-through removed.)
        case "command": {
          // `/command <agentName> <message...>` — inject a directive into a
          // running sub-agent's next turn. The sub-agent tool body's loop
          // consumes `pendingCommand` between turns, so the message lands
          // on the sub-agent's next LLM call (not mid-stream — that needs
          // LangGraph interrupt, deferred to a future phase).
          if (!parts[1] || !parts.slice(2).join(" ")) {
            return { handled: true, result: "Usage: /command <agentName> <message...>" };
          }
          const { queueCommand } = await import("@/agents/registry.js");
          const ok = queueCommand(parts[1], parts.slice(2).join(" "));
          return { handled: true, result: ok ? `Queued command for "${parts[1]}"` : `No agent named "${parts[1]}"` };
        }
        case "quit":
        case "exit":
          process.exit(0);
        default: {
          const cmd = getPluginCommand(action);
          if (cmd) return { handled: true, prompt: renderCommandBody(cmd.body, arg) };
          return { handled: true, result: `Unknown: /${action}. Try /help` };
        }
      }
    },
    [options.sessionId, options.onSwitchSession, options.onNewSession, options.onPersonaChange],
  );
}
