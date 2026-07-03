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
  }));
program.addCommand(skillCmd);

const memoryCmd = new Command("memory");
memoryCmd
  .description("Memory management commands")
  .addCommand(new Command("add").arguments("<content>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Add a memory")
    .action(async (content: string, options: { session: string }) => {
      const { addMemory } = await import("@/services/memory.js");
      const result = await addMemory(options.session, content);
      if (!result.results.length) { console.log("Memory save failed"); return; }
      console.log(result.results.length === 1
        ? `Memory saved: ${result.results[0].id}`
        : `Saved ${result.results.length} memories: ${result.results.map((r) => r.id).join(", ")}`);
    }))
  .addCommand(new Command("search").arguments("<query>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Semantic memory search")
    .action(async (query: string, options: { session: string }) => {
      const { searchMemory } = await import("@/services/memory.js");
      const { results } = await searchMemory(options.session, query);
      console.log(results.map((r) => `[${r.id}] ${r.memory}`).join("\n") || "No results");
    }))
  .addCommand(new Command("list")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("List all memories for a session")
    .action(async (options: { session: string }) => {
      const { listMemory } = await import("@/services/memory.js");
      const { results } = await listMemory(options.session);
      results.forEach((e) => console.log(`[${e.id}] ${e.memory.slice(0, 120)}`));
      if (!results.length) console.log("No memories");
    }))
  .addCommand(new Command("update").arguments("<id> <content>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Update a memory entry")
    .action(async (id: string, content: string, options: { session: string }) => {
      const { updateMemory } = await import("@/services/memory.js");
      const newId = await updateMemory(options.session, id, content);
      console.log(newId ? `Memory updated. New ID: ${newId}` : "Memory update failed");
    }))
  .addCommand(new Command("delete").arguments("<id>")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Delete a memory entry")
    .action(async (id: string, options: { session: string }) => {
      const { deleteMemory } = await import("@/services/memory.js");
      const ok = await deleteMemory(options.session, id);
      console.log(ok ? `Memory ${id} deleted` : "Memory delete failed");
    }))
  .addCommand(new Command("get").arguments("<id>")
    .description("Get a memory by ID")
    .action(async (id: string) => {
      const { getMemory } = await import("@/services/memory.js");
      const item = await getMemory(id);
      console.log(item ? `[${item.id}] ${item.memory}` : "Memory not found");
    }))
  .addCommand(new Command("history").arguments("<id>")
    .description("View memory change history")
    .action(async (id: string) => {
      const { getMemoryHistory } = await import("@/services/memory.js");
      const entries = await getMemoryHistory(id);
      if (!entries.length) { console.log("No history"); return; }
      entries.forEach((e: any) => console.log(`[${e.action}] ${new Date(e.createdAt || "").toLocaleString()}\n  ${String(e.newValue || e.previousValue || "").slice(0, 200)}`));
    }))
  .addCommand(new Command("delete-all")
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Delete all memories for a session")
    .action(async (options: { session: string }) => {
      const { deleteAllMemories } = await import("@/services/memory.js");
      const ok = await deleteAllMemories(options.session);
      console.log(ok ? "All memories deleted" : "Delete failed");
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
    .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
    .description("Get cron execution history from memory")
    .action(async (jobId: string | undefined, options: { session: string }) => {
      const { initMemory, listMemory } = await import("@/services/memory.js");
      await initMemory();
      const { results } = await listMemory(options.session);
      const cronEps = results.filter((e) => e.metadata?.source === "cron" && (!jobId || (e.metadata as any)?.jobId === jobId));
      if (!cronEps.length) { console.log("No cron execution history"); return; }
      cronEps.forEach((e) => console.log(`[${e.id}] ${(e.metadata as any)?.jobName || ''} | ${new Date(e.createdAt || '').toLocaleString()}\n  ${e.memory.slice(0, 200)}`));
    }));
program.addCommand(cronCmd);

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
  const chars = listPersonas();
  chars.forEach(c => console.log(`  ${c.id} — ${c.name}`));
  if (!chars.length) console.log("No characters. Add JSON files to ~/.lucky/characters/");
});
personaCmd.command("switch").arguments("<id>").description("Switch character").action(async (id: string) => {
  const { setActivePersona, getActivePersona } = await import("@/services/persona.js");
  if (setActivePersona(id)) console.log(`Switched to: ${getActivePersona().name}`);
  else console.log(`Character "${id}" not found`);
});
personaCmd.command("current").description("Show current character").action(async () => {
  const { getActivePersona } = await import("@/services/persona.js");
  const c = getActivePersona();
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

// Migrate a session's checkpoints.db: extract per-message usage into
// usage_log, NULL the payload on every checkpoint outside the kept
// window, then VACUUM to reclaim the freed pages. Safe to re-run.
// Use when a session's checkpoints.db has grown to hundreds of MB / GB
// from LangGraph's per-turn full-state snapshots — after this it
// settles to ~one-checkpoint-worth (~1-2 MB) + usage_log (~1 MB).
const sessionCmd = new Command("session");
sessionCmd.description("Session maintenance commands");
sessionCmd
  .command("compact-db")
  .arguments("[sessionId]")
  .option("-s, --session <id>", "Session ID (positional arg takes precedence)", "main")
  .description("Extract usage, prune old checkpoint payloads, and VACUUM to shrink checkpoints.db")
  .action(async (sessionIdArg: string | undefined, options: { session: string }) => {
    const { pruneOldCheckpoints } = await import("@/agents/checkpoint.js");
    const id = sessionIdArg ?? options.session;
    const before = Date.now();
    const result = pruneOldCheckpoints(id);
    const elapsed = Date.now() - before;
    const mb = (n: number) => (n / 1024 / 1024).toFixed(2);
    console.log(JSON.stringify({
      sessionId: result.threadId,
      totalRows: result.totalRows,
      prunedRows: result.prunedRows,
      prunedWrites: result.prunedWrites,
      usageRows: result.usageRows,
      bytesBefore: result.bytesBefore,
      bytesAfter: result.bytesAfter,
      sizeBeforeMB: mb(result.bytesBefore),
      sizeAfterMB: mb(result.bytesAfter),
      savedMB: mb(result.bytesBefore - result.bytesAfter),
      elapsedMs: elapsed,
    }, null, 2));
  });
program.addCommand(sessionCmd);

export default program;
