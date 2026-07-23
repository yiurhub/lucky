import { Command } from "commander";
import { createMarketplaceCommand } from "./marketplace.js";

/** `lucky plugin install|list|uninstall|enable|disable|update|validate|config|marketplace` — plugin lifecycle. */
export function createPluginCommand(): Command {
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

  // Nested `plugin marketplace add|remove|list|update` — Claude Code convention;
  // the first two-level command in this CLI.
  pluginCmd.addCommand(createMarketplaceCommand());

  return pluginCmd;
}