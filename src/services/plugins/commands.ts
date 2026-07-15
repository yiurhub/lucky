/** Plugin slash-command registry. Plugins contributing `commands/*.md` register
 *  them here at load time (the loader parses each .md via parseSkillContent);
 *  the TUI merges the set into its `/` autocomplete and, on a hit, sends the
 *  command's body as the next user message (Claude Code `/` semantics).
 *
 *  Mirrors the registration pattern of `registerPluginTools`: a module-level
 *  array keyed by name, with `source` (= plugin name) for bulk removal on
 *  uninstall. No materialisation — the .md bodies live in the plugin dir. */

import type { PluginCommand } from "./types.js";

const commands: PluginCommand[] = [];

/** Register plugin-contributed commands. A bare name is claimed first-wins (a
 *  plugin never shadows a builtin or an earlier plugin); on collision the new
 *  command is still reachable under `<plugin>:<name>` so nothing is silently
 *  dropped — the user types `/<plugin>:<name>` to fire the shadowed one.
 *  Case-insensitive on both keys. */
export function registerPluginCommands(cmds: PluginCommand[]): void {
  const taken = new Map(commands.map((c) => [c.name.toLowerCase(), c]));
  for (const c of cmds) {
    const lc = c.name.toLowerCase();
    if (!taken.has(lc)) {
      commands.push(c);
      taken.set(lc, c);
      continue;
    }
    const namespaced = `${c.source}:${c.name}`;
    const nsLc = namespaced.toLowerCase();
    if (taken.has(nsLc)) continue;
    const aliased = { ...c, name: namespaced };
    commands.push(aliased);
    taken.set(nsLc, aliased);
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

/** Claude Code slash-command placeholder: the body authors a prompt and
 *  `$ARGUMENTS` is where the caller's trailing args land. No placeholder +
 *  args present → append the args (don't silently drop them); no args →
 *  leave the body untouched. */
const ARGUMENTS_PLACEHOLDER = "$ARGUMENTS";

export function renderCommandBody(body: string, arg: string): string {
  if (body.includes(ARGUMENTS_PLACEHOLDER)) return body.replaceAll(ARGUMENTS_PLACEHOLDER, arg);
  return arg ? `${body}\n\n${arg}` : body;
}
