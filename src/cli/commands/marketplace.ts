import { Command } from "commander";

/** `plugin marketplace add|remove|list` — the first two-level command in this
 *  CLI. Mirrors the knowledge.ts factory: lazy `await import` per action,
 *  plain console output (matches the existing plugin install/list commands). */
export function createMarketplaceCommand(): Command {
  const mkt = new Command("marketplace").description("Manage Claude-Code-style plugin marketplaces");

  mkt.command("add").arguments("<source>")
    .description("Add a marketplace (git repo / local dir with .claude-plugin/marketplace.json)")
    .action(async (source: string) => {
      const { addMarketplace } = await import("@/services/plugins/marketplace.js");
      const r = await addMarketplace(source);
      if (!r.ok) { console.log(r.error); process.exitCode = 1; return; }
      console.log(`Added marketplace "${r.name}" (${r.id}) — ${r.plugins} plugin(s)`);
    });

  mkt.command("remove").arguments("<id>")
    .description("Remove an added marketplace by id")
    .action(async (id: string) => {
      const { removeMarketplace } = await import("@/services/plugins/marketplace.js");
      const r = removeMarketplace(id);
      if (!r.ok) { console.log(r.error); process.exitCode = 1; return; }
      console.log(`Removed marketplace "${id}".`);
    });

  mkt.command("update").arguments("<id>")
    .description("Re-fetch an added marketplace and atomically replace its cached copy")
    .action(async (id: string) => {
      const { updateMarketplace } = await import("@/services/plugins/marketplace.js");
      const r = await updateMarketplace(id);
      if (!r.ok) { console.log(r.error); process.exitCode = 1; return; }
      console.log(`Updated marketplace "${r.id}" (${r.name}) — ${r.plugins} plugin(s)`);
    });

  mkt.command("list").description("List added marketplaces and their plugin counts")
    .action(async () => {
      const { listMarketplaces } = await import("@/services/plugins/marketplace.js");
      const mks = listMarketplaces();
      if (!mks.length) { console.log("No marketplaces added. Try `lucky plugin marketplace add <repo>`."); return; }
      for (const m of mks) {
        console.log(`  ${m.id} (${m.name}) — ${m.pluginCount} plugin(s)  source: ${m.source}`);
      }
    });

  return mkt;
}
