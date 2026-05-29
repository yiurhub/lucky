import { Command } from "commander";

export const program = new Command();

program
  .name("lucky")
  .description("AI Agent with TUI, WebSocket API, and Firecracker sandbox")
  .version("1.0.0");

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
    const result = pauseTask(id);
    console.log(result ? `Task ${id} paused` : `Task ${id} not found or not running`);
  });
taskCmd
  .command("resume")
  .arguments("<id>")
  .description("Resume a paused task")
  .action(async (id: string) => {
    const { resumeTask } = await import("@/services/task.js");
    const result = resumeTask(id);
    console.log(result ? `Task ${id} resumed` : `Task ${id} not found or not paused`);
  });
taskCmd
  .command("cancel")
  .arguments("<id>")
  .description("Cancel a task")
  .action(async (id: string) => {
    const { cancelTask } = await import("@/services/task.js");
    const result = cancelTask(id);
    console.log(result ? `Task ${id} cancelled` : `Task ${id} not found`);
  });
taskCmd
  .command("stats")
  .description("Show task statistics")
  .action(async () => {
    const { getTaskStats } = await import("@/services/task.js");
    console.log(JSON.stringify(getTaskStats(), null, 2));
  });
program.addCommand(taskCmd);

program
  .command("write")
  .arguments("<path> <content>")
  .description("Write content to a file (with git version tracking)")
  .action(async (path: string, content: string) => {
    const { writeFile } = await import("@/services/filesystem.js");
    await writeFile(path, content, "main");
  });

program
  .command("read")
  .arguments("<path>")
  .description("Read file content")
  .action(async (path: string) => {
    const { readFile } = await import("@/services/filesystem.js");
    await readFile(path, "main");
  });

program
  .command("find")
  .arguments("<keyword>")
  .description("Search files by keyword")
  .action(async (keyword: string) => {
    const { findFiles } = await import("@/services/filesystem.js");
    await findFiles(keyword, "main");
  });

program
  .command("history")
  .arguments("<path>")
  .description("View file version history")
  .action(async (path: string) => {
    const { fileHistory } = await import("@/services/filesystem.js");
    await fileHistory(path, "main");
  });

program
  .command("diff")
  .arguments("<path> <v1> <v2>")
  .description("Show differences between versions")
  .action(async (path: string, v1: string, v2: string) => {
    const { diff } = await import("@/services/filesystem.js");
    await diff(path, v1, v2, "main");
  });

program
  .command("rollback")
  .arguments("<path> <version>")
  .description("Rollback file to a specific version")
  .action(async (path: string, version: string) => {
    const { rollback } = await import("@/services/filesystem.js");
    await rollback(path, version, "main");
  });

const skillCmd = new Command("skill");
skillCmd
  .description("Skill management commands")
  .addCommand(new Command("list").description("List installed skills").action(async () => {
    const { listSkills } = await import("@/services/skill.js");
    await listSkills();
  }))
  .addCommand(new Command("search").arguments("<keyword>").description("Search skill marketplace").action(async (keyword: string) => {
    const { searchSkills } = await import("@/services/skill.js");
    await searchSkills(keyword);
  }))
  .addCommand(new Command("download").arguments("<name>").description("Download and install a skill").action(async (name: string) => {
    const { downloadSkill } = await import("@/services/skill.js");
    await downloadSkill(name);
  }));
program.addCommand(skillCmd);

const memoryCmd = new Command("memory");
memoryCmd
  .description("Memory management commands")
  .addCommand(new Command("add").arguments("<content>").description("Add a memory").action(async (content: string) => {
    const { addMemory } = await import("@/services/memory.js");
    const id = await addMemory("main", content);
    console.log(id ? `Memory saved: ${id}` : "Memory save failed");
  }))
  .addCommand(new Command("search").arguments("<query>").description("Semantic memory search").action(async (query: string) => {
    const { searchMemory } = await import("@/services/memory.js");
    const results = await searchMemory("main", query);
    console.log(results.map((r: any) => `[${String(r.id).slice(0, 8)}] ${r.content}`).join("\n") || "No results");
  }));
program.addCommand(memoryCmd);

const cronCmd = new Command("cron");
cronCmd
  .description("Cron job management commands")
  .addCommand(new Command("list").description("List all cron jobs").action(async () => {
    const { listCronJobs } = await import("@/services/cron.js");
    const jobs = await listCronJobs();
    jobs.forEach(j => console.log(`[${j.id}] ${j.name} | ${j.schedule} | ${j.enabled ? 'on' : 'off'} | ${j.sessionId}`));
  }))
  .addCommand(new Command("add").arguments("<definition>").description("Add a cron job (name|schedule|task)").action(async (definition: string) => {
    const { addCronJob } = await import("@/services/cron.js");
    const [name, schedule, task] = definition.split("|");
    if (!name || !schedule || !task) { console.log("Format: name|schedule|task (e.g. 喝水提醒|0 9 * * *|该喝水了)"); return; }
    const id = await addCronJob(name, schedule, task);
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
  .addCommand(new Command("get").arguments("[jobId]").description("Get cron execution history from memory").action(async (jobId?: string) => {
    const { initMemory, listMemory } = await import("@/services/memory.js");
    await initMemory();
    const eps = await listMemory("main");
    const cronEps = eps.filter((e: any) => e.metadata?.source === "cron" && (!jobId || e.metadata?.jobId === jobId));
    if (!cronEps.length) { console.log("No cron execution history"); return; }
    cronEps.forEach((e: any) => console.log(`[${e.id.slice(0, 8)}] ${e.metadata?.jobName || ''} | ${new Date(e.timestamp).toLocaleString()}\n  ${e.content.slice(0, 200)}`));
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
program
  .command("webui")
  .alias("gui")
  .description("Start WebUI graphical interface")
  .option("-p, --port <port>", "Port to listen on")
  .action(async (opts) => {
    const { startWebUI } = await import("@/webui/app.js");
    const { getApiPort } = await import("@/config/index.js");
    await startWebUI(parseInt(opts.port) || getApiPort());
  });

export default program;
