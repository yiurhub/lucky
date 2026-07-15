import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "../commands-registry.js";

export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  const { getCommandDefs } = await import("../commands-registry.js");
  const defs = getCommandDefs();
  const lines: string[] = [];
  for (const d of defs) {
    lines.push(`  ${d.name}${d.args ? " " + d.args : ""} — ${d.description}`);
    if (d.subcommands) {
      for (const s of d.subcommands) {
        lines.push(`    ${d.name.slice(1)} ${s.name}${s.args ? " " + s.args : ""} — ${s.description}`);
      }
    }
  }
  return { type: "text", value: "Available commands:\n" + lines.join("\n") };
};
