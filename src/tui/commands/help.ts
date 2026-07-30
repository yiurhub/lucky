import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "./registry.js";

/** `/help` — Claude Code parity. Lists every slash command registered in
 *  the current session (builtins + plugin/skill-contributed) with its
 *  description and args hint, grouped by source. Mirrors CC's `/help`
 *  palette: a compact, scannable index the user can re-invoke after
 *  forgetting a command name. Dynamic import of the registry avoids the
 *  cycle (registry already imports every command at module load). */
export const call = async (_args: string, _context: LocalJSXContext): Promise<LocalResult> => {
  const { getCommandDefs } = await import("./registry.js");
  const defs = getCommandDefs();
  const groups = new Map<string, typeof defs>();
  for (const d of defs) {
    const src = d.source ?? "builtin";
    const arr = groups.get(src) ?? [];
    arr.push(d);
    groups.set(src, arr);
  }
  const lines: string[] = ["Available commands:"];
  for (const src of ["builtin", "plugin", "skill"]) {
    const arr = groups.get(src);
    if (!arr?.length) continue;
    lines.push(`  [${src}]`);
    for (const d of arr) {
      const args = d.args ? ` ${d.args}` : "";
      lines.push(`    ${d.name}${args} — ${d.description ?? ""}`);
    }
  }
  return { type: "text", value: lines.join("\n") };
};