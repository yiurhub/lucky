import { Command } from "commander";

const SESSION_OPTION = { flags: "-s, --session <id>", description: "Session ID", defaultValue: "main" };

/** Get the active memory provider or throw a user-facing message. */
async function provider() {
  const { getActiveProvider } = await import("@/services/providers/memory/provider.js");
  const p = getActiveProvider();
  if (!p) throw new Error("No memory plugin installed. Run `lucky plugin install <name>` (e.g. `mem0`).");
  return p;
}

/** `lucky memory add|search|list|update|delete|get|history|delete-all|providers` — mem0 ops. */
export function createMemoryCommand(): Command {
  const memoryCmd = new Command("memory");
  memoryCmd.description("Memory management commands");

  memoryCmd
    .addCommand(new Command("add").arguments("<content>")
      .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
      .description("Add a memory")
      .action(async (content: string, options: { session: string }) => {
        try {
          const p = await provider();
          const result = await p.add({ sessionId: options.session }, content);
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
        const p = await provider();
        const { results } = await p.search({ sessionId: options.session }, query);
        console.log(results.map((r) => `[${r.id}] ${r.memory}`).join("\n") || "No results");
      }))
    .addCommand(new Command("list")
      .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
      .description("List all memories for a session")
      .action(async (options: { session: string }) => {
        const p = await provider();
        const { results } = await p.list({ sessionId: options.session });
        results.forEach((e) => console.log(`[${e.id}] ${e.memory.slice(0, 120)}`));
        if (!results.length) console.log("No memories");
      }))
    .addCommand(new Command("update").arguments("<id> <content>")
      .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
      .description("Update a memory entry")
      .action(async (id: string, content: string, options: { session: string }) => {
        const p = await provider();
        const newId = await p.update({ sessionId: options.session }, id, content);
        console.log(newId ? `Memory updated. New ID: ${newId}` : "Memory update failed");
      }))
    .addCommand(new Command("delete").arguments("<id>")
      .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
      .description("Delete a memory entry")
      .action(async (id: string, options: { session: string }) => {
        const p = await provider();
        const ok = await p.delete({ sessionId: options.session }, id);
        console.log(ok ? `Memory ${id} deleted` : "Memory delete failed");
      }))
    .addCommand(new Command("get").arguments("<id>")
      .description("Get a memory by ID")
      .action(async (id: string) => {
        const p = await provider();
        const item = await p.get({ sessionId: "main" }, id);
        console.log(item ? `[${item.id}] ${item.memory}` : "Memory not found");
      }))
    .addCommand(new Command("history").arguments("<id>")
      .description("View memory change history")
      .action(async (id: string) => {
        const p = await provider();
        const entries = await p.history({ sessionId: "main" }, id);
        if (!entries.length) { console.log("No history"); return; }
        entries.forEach((e: any) => console.log(`[${e.action}] ${new Date(e.createdAt || "").toLocaleString()}\n  ${String(e.newValue || e.previousValue || "").slice(0, 200)}`));
      }))
    .addCommand(new Command("delete-all")
      .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
      .description("Delete all memories for a session")
      .action(async (options: { session: string }) => {
        const p = await provider();
        const ok = await p.deleteAll({ sessionId: options.session });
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

  return memoryCmd;
}
