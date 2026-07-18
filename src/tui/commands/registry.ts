import { getPluginCommand, getPluginCommands, renderCommandBody } from "@/services/plugins/commands.js";
import { recordSkillUsage } from "@/services/skill-usage.js";

/** Claude Code-aligned command type system with lazy loading.
 *  Three command types:
 *  - prompt: Expands to text sent to the model (skills, model-invocable commands)
 *  - local: Async text output only (no Ink UI)
 *  - local-jsx: Full Ink UI (menus, forms, fullscreen views)
 *
 *  Commands are lazy-loaded via `load()` to defer heavy dependencies.
 */
export type CommandType = 'prompt' | 'local' | 'local-jsx';

/** Context passed to local-jsx commands (Ink UI rendering). */
export interface LocalJSXContext {
  sessionId: string;
  onSwitchSession?: (id: string) => void;
  onNewSession?: () => void;
  onClearThread?: () => void;
  onPersonaChange?: (name: string) => void;
  /** Mutable ref to the assistant-ui runtime — commands that mutate the
   *  thread (e.g. /compact reloading the checkpoint) need this. */
  runtimeRef?: { current: any };
}

/** Result returned by local commands (text output only). */
export type LocalResult =
  | { type: 'text'; value: string }
  | { type: 'skip' } // Skip message display
  | { type: 'prompt'; value: string }; // Send as next user message

/** Auth/provider availability requirement (Claude Code aligned).
 *  Separate from isEnabled() — availability is static (who CAN use),
 *  isEnabled is dynamic (is it turned ON right now). */
export type CommandAvailability = 'claude-ai' | 'console';

/** Module shape returned by load() for lazy-loaded local commands. */
export interface LocalCommandModule {
  call?: (...args: unknown[]) => Promise<LocalResult>;
}

/** Module shape returned by load() for lazy-loaded local-jsx commands. */
export interface LocalJSXCommandModule {
  render?: (context: LocalJSXContext) => React.ReactNode;
}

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
  /** Claude Code-aligned: command type (prompt/local/local-jsx) */
  type?: CommandType;
  /** Lazy-load the command implementation via dynamic import */
  load?: () => Promise<LocalCommandModule | LocalJSXCommandModule>;
  /** Where the command was loaded from (for source labeling) */
  source?: 'builtin' | 'plugin' | 'skill';
  /** Availability: auth/provider requirement (static gate) */
  availability?: CommandAvailability[];
  /** isEnabled(): whether the command is currently enabled (feature flags, env checks) */
  isEnabled?: () => boolean;
  /** Whether the command should be hidden from typeahead/help */
  isHidden?: boolean;
  /** User-facing name (can differ from `name` for plugin commands with prefixes) */
  userFacingName?: () => string;
  /** For plugin commands — the raw body template */
  body?: string;
}

/** Lazy-loaded builtin command modules. Each export is a command implementation
 *  loaded only when the command is invoked. */
export interface BuiltinCommandModule {
  call?: (...args: unknown[]) => Promise<LocalResult>;
  render?: (context: LocalJSXContext) => React.ReactNode;
}

/** Helper to lazy-load a builtin command from src/tui/commands/. */
function lazyCommand(name: string): () => Promise<BuiltinCommandModule> {
  return () => import(`./${name.replace(/\//g, '-')}.js`);
}

/** Builtin slash commands — the display truth (two-level). All commands
 *  are lazy-loaded via their `load()` function. Parents expose their
 *  sub-actions as the second step. */
export const BUILTIN_COMMAND_DEFS: CommandDef[] = [
  { name: "/help", description: "Show available commands", load: lazyCommand("help") },
  {
    name: "/persona",
    description: "Personas",
    args: "<id>",
    type: "local-jsx",
    load: lazyCommand("persona"),
    subcommands: [{ name: "list", description: "List personas" }],
  },
  {
    name: "/memory",
    description: "Memory store",
    type: "local",
    load: lazyCommand("memory"),
    subcommands: [
      { name: "search", args: "<query>", description: "Search memories" },
      { name: "add", args: "<content>", description: "Add a memory" },
      { name: "list", description: "List memories" },
    ],
  },
  {
    name: "/skill",
    description: "Skills",
    type: "local",
    load: lazyCommand("skill"),
    subcommands: [{ name: "list", description: "List installed skills" }],
  },
  {
    name: "/cron",
    description: "Cron jobs",
    type: "local-jsx",
    load: lazyCommand("cron"),
    subcommands: [{ name: "list", description: "List cron jobs" }],
  },
  {
    name: "/plugin",
    description: "Plugins",
    type: "local",
    load: lazyCommand("plugin"),
    subcommands: [
      { name: "install", args: "<src>", description: "Install a plugin" },
      { name: "list", description: "List installed plugins" },
      { name: "uninstall", args: "<name>", description: "Uninstall a plugin" },
      { name: "marketplace", args: "add <repo> | remove <id> | list", description: "Manage marketplaces" },
    ],
  },
  { name: "/config", description: "Show current config", type: "local", load: lazyCommand("config") },
  { name: "/model", description: "Pick model", type: "local-jsx", load: lazyCommand("model") },
  { name: "/mode", description: "Pick agent mode (default / plan / accept-edits / bypass)", type: "local-jsx", load: lazyCommand("mode") },
  { name: "/permissions", description: "Manage allow/deny tool permission rules", type: "local", load: lazyCommand("permissions") },
  { name: "/agents", description: "List registered agents", type: "local-jsx", load: lazyCommand("agents") },
  { name: "/tasks", description: "Toggle the Tasks panel", type: "local-jsx", load: lazyCommand("tasks") },
  { name: "/usage", description: "Show usage statistics", type: "local-jsx", load: lazyCommand("usage") },
  { name: "/stats", description: "Show fullscreen usage stats", type: "local-jsx", load: lazyCommand("stats") },
  { name: "/new", description: "Start a new session", type: "local", load: lazyCommand("new") },
  { name: "/clear", description: "Clear conversation (keep session)", type: "local", load: lazyCommand("clear") },
  { name: "/compact", args: "[instructions]", description: "Compact conversation with optional focus", type: "local", load: lazyCommand("compact") },
  { name: "/session", args: "<id>", description: "Switch session", type: "local", load: lazyCommand("session") },
  { name: "/watch", args: "<name>", description: "Watch sub-agent output", type: "local", load: lazyCommand("watch") },
  { name: "/unwatch", description: "Stop watching sub-agent", type: "local", load: lazyCommand("unwatch") },
  { name: "/quit", description: "Exit", type: "local", load: lazyCommand("quit") },
];

/** Check whether a command meets its availability requirement.
 *  Commands without availability are treated as universal.
 *  This runs before isEnabled() so that provider-gated commands are hidden
 *  regardless of feature-flag state. */
export function meetsAvailabilityRequirement(cmd: CommandDef): boolean {
  if (!cmd.availability) return true;
  // TODO: Implement auth checks (claude-ai subscriber, console API key user)
  // For now, all commands pass availability check
  return true;
}

/** CC parity: when the process runs under a remote / bridge surface
 *  (env LUCKY_REMOTE or LUCKY_BRIDGE) only commands in this whitelist
 *  are exposed. Remote surfaces have no human at the keyboard, so any
 *  command that could spawn UI / write files / change config is hidden
 *  from typeahead AND rejected at executeCommand() — defense in depth
 *  in case a caller bypasses the listing. */
const REMOTE_WHITELIST = new Set(["/help", "/clear", "/compact", "/cost", "/usage"]);

/** Builtin defs (top level only) + plugin-contributed commands as leaves.
 *  Builtin wins on exact-name collision. Filters by availability, isEnabled,
 *  and the REMOTE/BRIDGE whitelist. */
export function getCommandDefs(): CommandDef[] {
  const merged: CommandDef[] = [];
  const seen = new Set<string>();
  const remoteMode = process.env.LUCKY_REMOTE === "1" || process.env.LUCKY_BRIDGE === "1";

  // Add builtin commands that pass availability and isEnabled checks
  for (const d of BUILTIN_COMMAND_DEFS) {
    if (!meetsAvailabilityRequirement(d)) continue;
    if (d.isEnabled?.() === false) continue;
    if (d.isHidden) continue;
    if (remoteMode && !REMOTE_WHITELIST.has(d.name)) continue;
    merged.push(d);
    seen.add(d.name);
  }

  // Add plugin commands (plugins are lazy, no runtime filter)
  for (const c of getPluginCommands()) {
    const name = `/${c.name}`;
    if (seen.has(name)) continue;
    merged.push({
      name,
      description: c.description,
      type: "prompt",
      source: "plugin",
      body: c.body,
    });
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

/** Find a command definition by name. Supports both top-level names and
 *  subcommand paths like `/memory search`. Returns null when running
 *  under REMOTE/BRIDGE for a non-whitelisted command (the listing path
 *  also filters, but executeCommand calls findCommandDef directly in
 *  some flows). */
export function findCommandDef(input: string): CommandDef | null {
  const parts = input.trim().split(/\s+/);
  const baseName = parts[0];
  const subName = parts[1];
  const remoteMode = process.env.LUCKY_REMOTE === "1" || process.env.LUCKY_BRIDGE === "1";

  const defs = getCommandDefs();
  const base = defs.find((d) => d.name === baseName);
  if (!base) return null;
  if (remoteMode && !REMOTE_WHITELIST.has(base.name)) return null;

  // If it's a subcommand lookup, find the matching subcommand
  if (subName && base.subcommands) {
    const sub = base.subcommands.find((s) => s.name === subName);
    if (sub) {
      // Return a merged def with subcommand properties
      return { ...base, ...sub, name: `${baseName} ${subName}` };
    }
  }

  return base;
}

/** Execute a lazy-loaded command. Returns the result or throws. */
export async function executeCommand(
  input: string,
  context: LocalJSXContext,
): Promise<LocalResult | React.ReactNode> {
  const def = findCommandDef(input);
  if (!def) {
    return { type: "text", value: `Unknown command: ${input}. Try /help` };
  }

  // REMOTE/BRIDGE defense in depth — findCommandDef already filtered, but a
  // future refactor could route plugin commands through a different lookup;
  // block here too so plugin-registered commands (which may write files /
  // spawn UI) never execute under a headless surface.
  const remoteMode = process.env.LUCKY_REMOTE === "1" || process.env.LUCKY_BRIDGE === "1";
  if (remoteMode && !REMOTE_WHITELIST.has(def.name)) {
    return { type: "text", value: `Command "${def.name}" not available in remote/bridge mode.` };
  }

  const parts = input.trim().split(/\s+/);
  const args = parts.slice(1).join(" ");

  // CC processSlashCommand.tsx:530 records usage for prompt-type commands so
  // the suggestion ranking can prefer frequently-used skills. Builtins
  // (local/local-jsx) are always present and excluded — only discoverable
  // prompt commands (plugins/skills) carry tracking.
  if (def.type === "prompt") recordSkillUsage(def.name);

  // Handle plugin commands (prompt type — expand to text)
  if (def.source === "plugin" && def.body) {
    const pluginCmd = getPluginCommand(def.name.slice(1));
    if (pluginCmd) {
      return { type: "prompt", value: renderCommandBody(pluginCmd.body, args) };
    }
  }

  // Handle lazy-loaded builtin commands
  if (def.load) {
    const mod = await def.load();

    // For local-jsx commands, return the rendered component
    if (def.type === "local-jsx") {
      const jsxMod = mod as LocalJSXCommandModule;
      if (jsxMod.render) {
        return jsxMod.render(context);
      }
    }

    // For local commands (and local-jsx commands without a `render`, e.g. the
    // picker openers /model /mode /agents /tasks /usage /stats /persona /cron),
    // call the handler.
    if (def.type === "local" || !def.type || def.type === "local-jsx") {
      const localMod = mod as LocalCommandModule;
      if (localMod.call) {
        return localMod.call(args, context);
      }
    }

    // For prompt commands (not used yet in builtin, but for completeness)
    if (def.type === "prompt") {
      const localMod = mod as LocalCommandModule;
      if (localMod.call) {
        return localMod.call(args, context);
      }
    }
  }

  return { type: "text", value: `Command "${input}" has no implementation` };
}
