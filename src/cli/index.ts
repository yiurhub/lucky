import { Command } from "commander";
import pkg from "../../package.json";

export const program = new Command();

const SESSION_OPTION = { flags: "-s, --session <id>", description: "Session ID", defaultValue: "main" };

program
  .name("lucky")
  .description("AI Agent with TUI, WebSocket API, and Firecracker sandbox")
  .version(pkg.version, "-v, --version");

program
  .command("serve")
  .description("Start lucky server (API + WebSocket)")
  .option("--dangerously-skip-permissions", "Bypass all tool permission prompts (bypass-permissions mode)")
  .option("--permission-mode <mode>", "Permission mode: default|plan|acceptEdits|bypassPermissions")
  .action(async () => {
    const { serve } = await import("@/api/server.js");
    await serve();
  });

const taskCmd = new Command("task");
taskCmd.description("Task management commands");
taskCmd
  .command("list")
  .description("List all tasks")
  .option("-s, --status <status>", "Filter by status")
  .action(async (options) => {
    const { listAllTasks, listTasks } = await import("@/services/task.js");
    if (options.status) {
      const tasks = listAllTasks(options.status as any);
      console.log(JSON.stringify(tasks, null, 2));
    } else {
      await listTasks();
    }
  });
taskCmd
  .command("show")
  .arguments("<id>")
  .description("Show task details")
  .action(async (id: string) => {
    const { showTask } = await import("@/services/task.js");
    await showTask(id);
  });
taskCmd
  .command("pause")
  .arguments("<id>")
  .description("Pause a running task")
  .action(async (id: string) => {
    const { pauseTask } = await import("@/services/task.js");
    const result = await pauseTask(id);
    console.log(result ? `Task ${id} paused` : `Task ${id} not found or not running`);
  });
taskCmd
  .command("resume")
  .arguments("<id>")
  .description("Resume a paused task")
  .action(async (id: string) => {
    const { resumeTask } = await import("@/services/task.js");
    const result = await resumeTask(id);
    console.log(result ? `Task ${id} resumed` : `Task ${id} not found or not paused`);
  });
taskCmd
  .command("cancel")
  .arguments("<id>")
  .description("Cancel a task")
  .action(async (id: string) => {
    const { cancelTask } = await import("@/services/task.js");
    const result = await cancelTask(id);
    console.log(result ? `Task ${id} cancelled` : `Task ${id} not found`);
  });
taskCmd
  .command("stats")
  .description("Show task statistics")
  .action(async () => {
    const { getTaskStats } = await import("@/services/task.js");
    console.log(JSON.stringify(await getTaskStats(), null, 2));
  });
program.addCommand(taskCmd);

program
  .command("write")
  .arguments("<path> <content>")
  .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
  .description("Write content to a file (with git version tracking)")
  .action(async (path: string, content: string, options: { session: string }) => {
    const { writeFile } = await import("@/services/filesystem.js");
    await writeFile(path, content, options.session);
  });

program
  .command("read")
  .arguments("<path>")
  .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
  .description("Read file content")
  .action(async (path: string, options: { session: string }) => {
    const { readFile } = await import("@/services/filesystem.js");
    await readFile(path, options.session);
  });

program
  .command("find")
  .arguments("<keyword>")
  .description("Search files by keyword")
  .action(async (keyword: string) => {
    const { findFiles } = await import("@/services/filesystem.js");
    await findFiles(keyword);
  });

program
  .command("history")
  .arguments("<path>")
  .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
  .description("View file version history")
  .action(async (path: string, options: { session: string }) => {
    const { fileHistory } = await import("@/services/filesystem.js");
    await fileHistory(options.session);
  });

program
  .command("diff")
  .arguments("<path> <v1> <v2>")
  .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
  .description("Show differences between versions")
  .action(async (path: string, v1: string, v2: string, options: { session: string }) => {
    const { diff } = await import("@/services/filesystem.js");
    await diff(path, v1, v2, options.session);
  });

program
  .command("rollback")
  .arguments("<path> <version>")
  .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
  .description("Rollback file to a specific version")
  .action(async (path: string, version: string, options: { session: string }) => {
    const { rollback } = await import("@/services/filesystem.js");
    await rollback(path, version, options.session);
  });

const skillCmd = new Command("skill");
skillCmd
  .description("Skill management commands")
  .addCommand(new Command("list").description("List installed skills").action(async () => {
    const { list } = await import("@/services/skill.js");
    const skills = await list();
    if (!skills.length) { console.log("No skills installed."); return; }
    for (const s of skills) console.log(`  ${s.name}: ${s.description}  [${s.source}]`);
  }))
  .addCommand(new Command("search").arguments("<keyword>").description("Search installed skills").action(async (keyword: string) => {
    const { search } = await import("@/services/skill.js");
    const skills = await search(keyword);
    if (!skills.length) { console.log("No matches."); return; }
    for (const s of skills) console.log(`  ${s.name}: ${s.description}`);
  }))
  .addCommand(new Command("install").arguments("<name>").description("Install a skill from the default registry").action(async (name: string) => {
    const { install } = await import("@/services/skill.js");
    const r = await install(name);
    if (!r.ok) console.log(r.error);
    else console.log(`Installed "${name}".`);
  }))
  // Toggle auto-learn (skill auto-generation pipeline). Off by default
  // — turning it on lets the agent crystallise successful trajectories
  // into reusable SKILL.md files via the 5-stage pipeline.
  .addCommand(new Command("autolearn")
    .arguments("<enabled>")
    .description("Enable or disable skill auto-generation: lucky skill autolearn on|off")
    .action(async (enabled: string) => {
      const on = enabled.toLowerCase() === "on" || enabled === "true" || enabled === "1";
      const off = enabled.toLowerCase() === "off" || enabled === "false" || enabled === "0";
      if (!on && !off) {
        console.log(`Invalid value "${enabled}". Use "on" or "off".`);
        process.exitCode = 1;
        return;
      }
      const { loadConfig, writeConfig } = await import("@/config/index.js");
      const cfg = loadConfig();
      writeConfig({ ...cfg, skill: { ...(cfg.skill ?? { autoLearn: false, minToolCalls: 5 }), autoLearn: on } });
      console.log(`skill.autoLearn = ${on}`);
    }));
program.addCommand(skillCmd);

const memoryCmd = new Command("memory");
memoryCmd
  .description("Memory management commands")
  .addCommand(new Command("add").arguments("<content>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Add a memory")
    .action(async (content: string, options: { session: string }) => {
      try {
        const { addMemory } = await import("./memory-actions.js");
        const result = await addMemory(options.session, content);
        console.log(result.results.length === 1
          ? `Memory saved: ${result.results[0].id}`
          : `Saved ${result.results.length} memories: ${result.results.map((r) => r.id).join(", ")}`);
      } catch (e: any) {
        console.log(`Memory save failed: [${e.code ?? "unknown"}] ${e.message}${e.attempts > 1 ? ` (after ${e.attempts} attempts)` : ""}`);
        process.exitCode = 1;
      }
    }))
  .addCommand(new Command("search").arguments("<query>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Semantic memory search")
    .action(async (query: string, options: { session: string }) => {
      const { searchMemory } = await import("./memory-actions.js");
      const { results } = await searchMemory(options.session, query);
      console.log(results.map((r) => `[${r.id}] ${r.memory}`).join("\n") || "No results");
    }))
  .addCommand(new Command("list")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("List all memories for a session")
    .action(async (options: { session: string }) => {
      const { listMemory } = await import("./memory-actions.js");
      const { results } = await listMemory(options.session);
      results.forEach((e) => console.log(`[${e.id}] ${e.memory.slice(0, 120)}`));
      if (!results.length) console.log("No memories");
    }))
  .addCommand(new Command("update").arguments("<id> <content>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Update a memory entry")
    .action(async (id: string, content: string, options: { session: string }) => {
      const { updateMemory } = await import("./memory-actions.js");
      const newId = await updateMemory(options.session, id, content);
      console.log(newId ? `Memory updated. New ID: ${newId}` : "Memory update failed");
    }))
  .addCommand(new Command("delete").arguments("<id>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Delete a memory entry")
    .action(async (id: string, options: { session: string }) => {
      const { deleteMemory } = await import("./memory-actions.js");
      const ok = await deleteMemory(options.session, id);
      console.log(ok ? `Memory ${id} deleted` : "Memory delete failed");
    }))
  .addCommand(new Command("get").arguments("<id>")
    .description("Get a memory by ID")
    .action(async (id: string) => {
      const { getMemory } = await import("./memory-actions.js");
      const item = await getMemory(id);
      console.log(item ? `[${item.id}] ${item.memory}` : "Memory not found");
    }))
  .addCommand(new Command("history").arguments("<id>")
    .description("View memory change history")
    .action(async (id: string) => {
      const { getMemoryHistory } = await import("./memory-actions.js");
      const entries = await getMemoryHistory(id);
      if (!entries.length) { console.log("No history"); return; }
      entries.forEach((e: any) => console.log(`[${e.action}] ${new Date(e.createdAt || "").toLocaleString()}\n  ${String(e.newValue || e.previousValue || "").slice(0, 200)}`));
    }))
  .addCommand(new Command("delete-all")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Delete all memories for a session")
    .action(async (options: { session: string }) => {
      const { deleteAllMemories } = await import("./memory-actions.js");
      const ok = await deleteAllMemories(options.session);
      console.log(ok ? "All memories deleted" : "Delete failed");
    }))
  .addCommand(new Command("providers")
    .description("List memory providers and show which is active")
    .action(async () => {
      const { listMemoryProviders, getActiveProvider } = await import("@/services/providers/memory/provider.js");
      const { loadConfig } = await import("@/config/index.js");
      const configured = loadConfig().memory?.provider;
      const active = getActiveProvider()?.name ?? null;
      const available = listMemoryProviders();
      const activating = configured && !active && available.includes(configured) ? " — still activating" : "";
      console.log(`Configured: ${configured ?? "(none)"}`);
      console.log(`Active:     ${active ?? "(none)"}${activating}`);
      console.log(`Available:  ${available.length ? available.join(", ") : "(none)"}`);
    }));
program.addCommand(memoryCmd);

const cronCmd = new Command("cron");
cronCmd
  .description("Cron job management commands")
  .addCommand(new Command("list").description("List all cron jobs").action(async () => {
    const { listCronJobs } = await import("@/services/cron.js");
    const jobs = await listCronJobs();
    jobs.forEach(j => console.log(`[${j.id}] ${j.name} | ${j.cron} | ${j.enabled ? 'on' : 'off'} | ${j.sessionId}`));
  }))
  .addCommand(new Command("add").arguments("<definition>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Add a cron job (name|cron|task)")
    .action(async (definition: string, options: { session: string }) => {
      const { addCronJob } = await import("@/services/cron.js");
      const [name, cron, task] = definition.split("|");
      if (!name || !cron || !task) { console.log("Format: name|cron|task (e.g. 喝水提醒|0 9 * * *|该喝水了)"); return; }
      const id = await addCronJob(name, cron, task, options.session, {});
      console.log(`Cron job created: ${id}`);
    }))
  .addCommand(new Command("stop").description("Stop all running cron jobs").action(async () => {
    const { stopAllCron } = await import("@/services/cron.js");
    const count = stopAllCron();
    console.log(`Stopped ${count} running cron job(s)`);
  }))
  .addCommand(new Command("remove").arguments("<id>").description("Remove a cron job").action(async (id: string) => {
    const { removeCronJob } = await import("@/services/cron.js");
    await removeCronJob(id);
    console.log(`Cron job ${id} removed`);
  }))
  .addCommand(new Command("toggle").arguments("<id> <enabled>").description("Enable/disable a cron job (true/false)").action(async (id: string, enabled: string) => {
    const { toggleCronJob } = await import("@/services/cron.js");
    const j = await toggleCronJob(id, enabled === "true");
    console.log(j ? `Cron ${j.name}: ${j.enabled ? 'enabled' : 'disabled'}` : `Job ${id} not found`);
  }))
  .addCommand(new Command("get").arguments("[jobId]")
    .description("Get cron execution history")
    .action(async (jobId: string | undefined) => {
      const { listCronJobs, readCronRuns } = await import("@/services/cron.js");
      if (jobId) {
        const runs = await readCronRuns(jobId);
        if (!runs.length) { console.log(`No execution history for job ${jobId}`); return; }
        runs.forEach((r) => console.log(`[${new Date(r.ts).toLocaleString()}] ${r.ok ? "OK" : "ERROR"}${r.error ? `: ${r.error}` : ""} | ${r.durationMs}ms | usage: ${r.usage?.input ?? 0}/${r.usage?.output ?? 0} tokens${r.usage?.cost !== undefined ? ` | cost: $${r.usage.cost.toFixed(4)}` : ""}\n  ${r.result?.slice(0, 200) ?? "(no result)"}`));
      } else {
        const jobs = await listCronJobs();
        if (!jobs.length) { console.log("No cron jobs configured"); return; }
        for (const job of jobs) {
          const runs = await readCronRuns(job.id, 3);
          console.log(`${job.name} (${job.id}): ${job.enabled ? "enabled" : "disabled"} | last ${runs.length} runs:`);
          if (!runs.length) console.log("  (no history)");
          runs.forEach((r) => console.log(`  [${new Date(r.ts).toLocaleString()}] ${r.ok ? "OK" : "ERROR"} | ${r.durationMs}ms | usage: ${r.usage?.input ?? 0}/${r.usage?.output ?? 0} tokens${r.usage?.cost !== undefined ? ` | cost: $${r.usage.cost.toFixed(4)}` : ""}`));
        }
      }
    }));
program.addCommand(cronCmd);

// Plugin command — single registration, no alias. `marketplace` is a
// sub-command of `plugin` (registered below), not a top-level command.
const pluginCmd = new Command("plugin");
pluginCmd.description("Plugin management commands");
pluginCmd
  .addCommand(new Command("install").arguments("<source>")
    .option("--enable", "compat no-op: install always hot-loads (Hermes/Codex CLI flag)")
    .description("Install from file/git/archive/registry or <plugin>@<marketplace> (native lucky, Claude Code .claude-plugin, SKILL.md, or commands/ dir)")
    .action(async (source: string) => {
      const { install } = await import("@/services/plugins/install.js");
      const r = await install(source);
      if (!r.ok) { console.log(r.error); process.exitCode = 1; return; }
      console.log(`Installed "${r.plugin?.name}" [${r.plugin?.provides.join(", ")}]`);
    }))
  .addCommand(new Command("list").description("List installed plugins").action(async () => {
    const { list } = await import("@/services/plugins/install.js");
    const plugins = list();
    if (!plugins.length) { console.log("No plugins installed."); return; }
    for (const p of plugins) {
      const state = p.enabled === false ? "disabled" : "enabled";
      console.log(`  ${p.name} (${p.version}) [${state}] — [${p.provides.join(", ")}]  source: ${p.source}`);
    }
  }))
  .addCommand(new Command("uninstall").arguments("<name>")
    .option("--keep-data", "Keep the per-plugin data dir (~/.lucky/plugins-data/<name>/)")
    .description("Uninstall a plugin by name")
    .action(async (name: string, opts: { keepData?: boolean }) => {
      const { uninstall } = await import("@/services/plugins/install.js");
      const r = await uninstall(name, { keepData: opts.keepData });
      if (!r.ok) { console.log(r.error); process.exitCode = 1; return; }
      console.log(`Uninstalled "${name}".`);
    }))
  .addCommand(new Command("enable").arguments("<name>").description("Enable a disabled plugin and hot-load it").action(async (name: string) => {
    const { enable } = await import("@/services/plugins/install.js");
    const r = await enable(name);
    if (!r.ok) { console.log(r.error); process.exitCode = 1; return; }
    console.log(`Enabled "${name}".`);
  }))
  .addCommand(new Command("disable").arguments("<name>").description("Disable a plugin (keep files, stop loading)").action(async (name: string) => {
    const { disable } = await import("@/services/plugins/install.js");
    const r = await disable(name);
    if (!r.ok) { console.log(r.error); process.exitCode = 1; return; }
    console.log(`Disabled "${name}".`);
  }))
  .addCommand(new Command("update").arguments("<name>").description("Re-fetch the recorded source and update a plugin").action(async (name: string) => {
    const { update } = await import("@/services/plugins/install.js");
    const r = await update(name);
    if (!r.ok) { console.log(r.error); process.exitCode = 1; return; }
    console.log(`Updated "${r.plugin?.name}" → ${r.plugin?.version} [${r.plugin?.provides.join(", ")}]`);
  }))
  .addCommand(new Command("validate").arguments("<dir>").description("Validate a plugin dir without installing").action(async (dir: string) => {
    const { validate } = await import("@/services/plugins/install.js");
    const r = validate(dir);
    if (r.format) console.log(`format: ${r.format}`);
    console.log(`provides: [${r.provides.join(", ")}]`);
    for (const w of r.warnings) console.log(`  warn: ${w}`);
    for (const e of r.errors) console.log(`  ERROR: ${e}`);
    if (!r.ok) process.exitCode = 1;
  }))
  .addCommand(new Command("config").arguments("<name> [key] [value]")
    .description("Get/set a plugin userConfig value (stored in config.plugins.pluginConfigs)")
    .action(async (name: string, key?: string, value?: string) => {
      const { loadConfig, writeConfig, reloadConfig } = await import("@/config/index.js");
      const cfg = loadConfig();
      const pluginConfigs = { ...(cfg.plugins?.pluginConfigs ?? {}) };
      const stored = { ...(pluginConfigs[name] ?? {}) };
      if (!key) {
        if (!Object.keys(stored).length) { console.log(`No userConfig stored for "${name}".`); return; }
        for (const [k, v] of Object.entries(stored)) console.log(`  ${k} = ${JSON.stringify(v)}`);
        return;
      }
      if (value === undefined) {
        console.log(key in stored ? `${key} = ${JSON.stringify(stored[key])}` : `${key} is not set`);
        return;
      }
      let parsed: unknown = value;
      try { parsed = JSON.parse(value); } catch { /* keep raw string */ }
      stored[key] = parsed;
      pluginConfigs[name] = stored;
      writeConfig({ ...cfg, plugins: { ...(cfg.plugins ?? { enabledPlugins: {}, extraKnownMarketplaces: {}, pluginConfigs: {} }), pluginConfigs } });
      reloadConfig();
      console.log(`Set ${name}.${key} = ${JSON.stringify(parsed)}`);
    }));
// Nested `plugin marketplace add|remove|list` — Claude Code convention; the
// first two-level command in this CLI.
const { createMarketplaceCommand } = await import("./commands/marketplace.js");
pluginCmd.addCommand(createMarketplaceCommand());
program.addCommand(pluginCmd);

// Usage command
const usageCmd = new Command("usage").description("Token and cost usage statistics");
usageCmd
  .command("aggregate").description("Show aggregate usage across all sessions")
  .option("-d, --days <n>", "Number of days to aggregate", "30")
  .action(async (options: { days: string }) => {
    const days = Number(options.days);
    const response = await fetch(`http://localhost:14521/api/v1/usage/aggregate?days=${days}`);
    if (!response.ok) {
      console.log(`Error: ${response.status} ${response.statusText}`);
      process.exitCode = 1;
      return;
    }
    const data = await response.json() as { days: number; rangeStart: string; rangeEnd: string; all: { totalCost: number; totalTokens: number; byModel: Array<{ model: string; cost: number; tokens: number }> }; bySession: Array<{ id: string; totalCost: number; byModel: Array<{ model: string; cost: number }> }> };
    console.log(`Aggregate usage (${data.days} days, ${data.rangeStart} → ${data.rangeEnd})`);
    console.log(`Total cost: $${data.all.totalCost.toFixed(4)}`);
    console.log(`Total tokens: ${data.all.totalTokens.toLocaleString()}`);
    if (data.all.byModel.length) {
      console.log("\nBy model:");
      for (const m of data.all.byModel) {
        console.log(`  ${m.model}: $${m.cost.toFixed(4)} (${m.tokens.toLocaleString()} tokens)`);
      }
    }
  });
// Separate chain — Commander's `.action()` returns the command it was called
// on, so chaining `.command("session")` after aggregate's action would nest
// session UNDER aggregate (making `lucky usage session` unreachable).
usageCmd
  .command("session").arguments("<sessionId>").description("Show usage for a specific session")
  .action(async (sessionId: string) => {
    const response = await fetch(`http://localhost:14521/api/v1/sessions/${sessionId}/usage`);
    if (!response.ok) {
      console.log(`Error: Session not found`);
      process.exitCode = 1;
      return;
    }
    const data = await response.json() as { cost: number; tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }; contextWindowFillPct: number; model: string };
    console.log(`Session: ${sessionId}`);
    console.log(`Model: ${data.model}`);
    console.log(`Cost: $${data.cost.toFixed(4)}`);
    console.log(`Tokens: ${data.tokens.input.toLocaleString()} input, ${data.tokens.output.toLocaleString()} output`);
    if (data.tokens.cacheRead > 0) console.log(`Cache: ${data.tokens.cacheRead.toLocaleString()} read, ${data.tokens.cacheWrite.toLocaleString()} write`);
    console.log(`Context window: ${Math.round(data.contextWindowFillPct * 100)}% filled`);
  });
program.addCommand(usageCmd);

// Knowledge base command
const { createKnowledgeCommand } = await import("./commands/knowledge.js");
program.addCommand(createKnowledgeCommand());

// MCP command
const mcpCmd = await import("./commands/mcp.js");
program.addCommand(mcpCmd.default);

const personaCmd = new Command("persona");
personaCmd.alias("char");
personaCmd.description("Character / persona commands");
personaCmd.command("list").description("List characters").action(async () => {
  const { listPersonas } = await import("@/services/persona.js");
  const chars = await listPersonas();
  chars.forEach(c => console.log(`  ${c.id} — ${c.name}`));
  if (!chars.length) console.log("No characters. Add JSON files to ~/.lucky/characters/");
});
personaCmd.command("switch").arguments("<id>").description("Switch character").action(async (id: string) => {
  const { setActivePersona, getActivePersona } = await import("@/services/persona.js");
  if (await setActivePersona(id)) console.log(`Switched to: ${(await getActivePersona()).name}`);
  else console.log(`Character "${id}" not found`);
});
personaCmd.command("current").description("Show current character").action(async () => {
  const { getActivePersona } = await import("@/services/persona.js");
  const c = await getActivePersona();
  console.log(`${c.id} — ${c.name}\n${c.character}`);
});
program.addCommand(personaCmd);

// Config command
program
  .command("config")
  .description("View or edit configuration")
  .option("--show", "Show current configuration")
  .option("--path", "Show config file path")
  .action(async (options) => {
    const { showConfig, getConfigPath } = await import("@/services/config.js");
    if (options.path) {
      console.log(getConfigPath());
    } else {
      await showConfig();
    }
  });

// Compact a session: summarize older messages and write the result back
// to the session's checkpoint. --prompt is optional; when omitted, the
// DEFAULT_COMPACT_PROMPT in agents/nodes.ts is used.
program
  .command("compact")
  .arguments("[sessionId]")
  .option("-s, --session <id>", "Session ID (positional arg takes precedence)", "main")
  .option("-p, --prompt <text>", "Summarization prompt (overrides default)")
  .description("Compact a session: summarize older messages and replace them with the summary")
  .action(async (sessionIdArg: string | undefined, options: { session: string; prompt?: string }) => {
    const { compactSession } = await import("@/agents/index.js");
    const result = await compactSession(sessionIdArg ?? options.session, options.prompt);
    console.log(result);
  });

export default program;
