import { getPluginCommands } from "@/services/commands.js";

/** A completable slash command. `name` is the token autocomplete matches and
 *  Tab inserts (top-level names carry a leading `/`, subcommand names do not).
 *  `args` is a display-only hint rendered in the menu, never inserted.
 *  `subcommands` makes this a parent whose entries appear as a SECOND step
 *  once the user types `/parent ` — keeping the top level to one row per
 *  command instead of flattening every subcommand into the root list. */
export interface CommandDef {
  name: string;
  description: string;
  args?: string;
  group?: string;
  subcommands?: CommandDef[];
}

/** Builtin slash commands — the display truth (two-level). The execution
 *  switch lives in `use-command-handler.ts` and is kept aligned with these
 *  names. Parents expose their sub-actions as the second step. */
export const BUILTIN_COMMAND_DEFS: CommandDef[] = [
  { name: "/help", description: "Show available commands" },
  {
    name: "/persona",
    description: "Personas",
    args: "<id>",
    subcommands: [{ name: "list", description: "List personas" }],
  },
  {
    name: "/memory",
    description: "Memory store",
    subcommands: [
      { name: "search", args: "<query>", description: "Search memories" },
      { name: "add", args: "<content>", description: "Add a memory" },
      { name: "list", description: "List memories" },
    ],
  },
  {
    name: "/task",
    description: "Tasks",
    subcommands: [
      { name: "list", description: "List tasks" },
      { name: "stats", description: "Show task statistics" },
    ],
  },
  {
    name: "/file",
    description: "Files",
    subcommands: [
      { name: "list", description: "List files" },
      { name: "read", args: "<path>", description: "Read a file" },
    ],
  },
  {
    name: "/skill",
    description: "Skills",
    subcommands: [{ name: "list", description: "List installed skills" }],
  },
  {
    name: "/cron",
    description: "Cron jobs",
    subcommands: [{ name: "list", description: "List cron jobs" }],
  },
  {
    name: "/plugin",
    description: "Plugins",
    subcommands: [
      { name: "install", args: "<src>", description: "Install a plugin" },
      { name: "list", description: "List installed plugins" },
      { name: "uninstall", args: "<name>", description: "Uninstall a plugin" },
      { name: "marketplace", args: "add <repo> | remove <id> | list", description: "Manage marketplaces" },
    ],
  },
  { name: "/search", args: "<keyword>", description: "Find files & memories" },
  { name: "/config", description: "Show current config" },
  { name: "/model", description: "Show model + providers" },
  { name: "/new", description: "Start a new session" },
  { name: "/session", args: "<id>", description: "Switch session" },
  { name: "/quit", description: "Exit" },
];

/** Builtin defs (top level only) + plugin-contributed commands as leaves.
 *  Builtin wins on exact-name collision. Called at render so a newly-registered
 *  plugin command appears with no reload. */
export function getCommandDefs(): CommandDef[] {
  const merged = [...BUILTIN_COMMAND_DEFS];
  const seen = new Set(merged.map((d) => d.name));
  for (const c of getPluginCommands()) {
    const name = `/${c.name}`;
    if (seen.has(name)) continue;
    merged.push({ name, description: c.description });
    seen.add(name);
  }
  return merged;
}

/** Backward-compatible flat name list (top names + `/parent sub` paths) for
 *  callers still consuming `string[]`. */
export function getCommands(): string[] {
  const out: string[] = [];
  for (const d of getCommandDefs()) {
    out.push(d.name);
    if (d.subcommands) for (const s of d.subcommands) out.push(`${d.name} ${s.name}`);
  }
  return out;
}
