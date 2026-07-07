/** Plugin slash-command registry. Plugins contributing `commands/*.md` register
 *  them here at load time (the loader parses each .md via parseSkillContent);
 *  the TUI merges the set into its `/` autocomplete and, on a hit, sends the
 *  command's body as the next user message (Claude Code `/` semantics).
 *
 *  Mirrors the registration pattern of `registerPluginTools`: a module-level
 *  array keyed by name, with `source` (= plugin name) for bulk removal on
 *  uninstall. No materialisation — the .md bodies live in the plugin dir. */

import type { PluginCommand } from "./plugin-types.js";

const commands: PluginCommand[] = [];

/** Register plugin-contributed commands. Name collisions keep the first
 *  registration (a plugin never shadows a builtin or an earlier plugin). */
export function registerPluginCommands(cmds: PluginCommand[]): void {
  const existing = new Set(commands.map((c) => c.name));
  for (const c of cmds) {
    if (existing.has(c.name)) continue;
    commands.push(c);
    existing.add(c.name);
  }
}

/** Drop every command contributed by `source` (a plugin name) on uninstall. */
export function unregisterPluginCommands(source: string): void {
  for (let i = commands.length - 1; i >= 0; i--) {
    if (commands[i].source === source) commands.splice(i, 1);
  }
}

export function getPluginCommands(): readonly PluginCommand[] {
  return commands;
}

export function getPluginCommand(name: string): PluginCommand | undefined {
  // Case-insensitive: the TUI lowercases the typed action, but plugin command
  // names are the .md filename verbatim — /commit must still match Commit.md.
  const lc = name.toLowerCase();
  return commands.find((c) => c.name.toLowerCase() === lc);
}
