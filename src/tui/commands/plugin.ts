import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "../commands-registry.js";

export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  const parts = args.trim().split(/\s+/);
  const sub = parts[0];

  if (!sub) {
    const { openPicker } = await import("../picker-store.js");
    openPicker("plugin");
    return { type: "skip" };
  }

  if (sub === "marketplace") {
    const msub = parts[1];
    if (msub === "add" && parts[2]) {
      const { addMarketplace } = await import("@/services/plugins/marketplace.js");
      const r = await addMarketplace(parts.slice(2).join(" "));
      return { type: "text", value: r.ok ? `Added marketplace "${r.name ?? r.id}" (${r.plugins ?? 0} plugins)` : `Add failed: ${r.error}` };
    }
    if (msub === "remove" && parts[2]) {
      const { removeMarketplace } = await import("@/services/plugins/marketplace.js");
      const r = removeMarketplace(parts[2]);
      return { type: "text", value: r.ok ? `Removed marketplace "${parts[2]}"` : `Remove failed: ${r.error}` };
    }
    if (msub === "list" || !msub) {
      const { listMarketplaces } = await import("@/services/plugins/marketplace.js");
      const mks = listMarketplaces();
      const text = mks.length ? mks.map((m) => `  ${m.id} — ${m.name} (${m.pluginCount} plugins)`).join("\n") : "No marketplaces added";
      return { type: "text", value: text };
    }
    return { type: "text", value: "Usage: /plugin marketplace add <repo> | remove <id> | list" };
  }

  const { list, install, uninstall } = await import("@/services/plugins/install.js");
  if (sub === "install" && parts[1]) {
    const r = await install(parts.slice(1).join(" "));
    return { type: "text", value: r.ok ? `Installed "${r.plugin?.name}" [${r.plugin?.provides.join(", ") || "?"}]` : `Install failed: ${r.error}` };
  }
  if (sub === "uninstall" && parts[1]) {
    const r = await uninstall(parts[1]);
    return { type: "text", value: r.ok ? `Uninstalled "${parts[1]}"` : `Uninstall failed: ${r.error}` };
  }
  if (sub === "list" || !sub) {
    const plugins = list();
    const text = plugins.length ? plugins.map((p) => `  ${p.name} (${p.version}) [${p.provides.join(", ")}]`).join("\n") : "No plugins installed";
    return { type: "text", value: text };
  }
  if (sub === "info" && parts[1]) {
    const plugins = list();
    const p = plugins.find((x) => x.name === parts[1]);
    if (!p) return { type: "text", value: `Plugin "${parts[1]}" not found` };
    return { type: "text", value: `${p.name} (${p.version})\n  provides: ${p.provides.join(", ")}\n  source: ${p.source}\n  path: ${p.path}${p.description ? "\n  " + p.description : ""}` };
  }
  return { type: "text", value: "Usage: /plugin install <src> | list | uninstall <name> | info <name> | marketplace add <repo> | remove <id> | list" };
};
