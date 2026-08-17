/** Slash-command registry. Each command module (`./<name>.ts`) exports a
 *  `call(args, context)` handler; this file aggregates them into a
 *  `getCommandDefs()` view for the autocomplete popup and dispatches typed
 *  commands to the right handler.
 *
 *  `LocalResult` / `LocalJSXContext` are the contract every builtin
 *  command's `call` shares with the dispatcher. `BuiltinCommandModule` is the
 *  per-module shape — `call` plus a `meta` snapshot — so command files
 *  can be statically imported here without circular references.
 *
 *  Plugin / skill commands register the same shape via the
 *  `addExternalCommand` API; the dispatch table is the union of builtins
 *  and whatever externals the active plugins have contributed. */
import type { ReactNode } from "react";

export type CommandSubDef = {
  name: string;
  description?: string;
  args?: string;
  subcommands?: CommandSubDef[];
};

export type CommandSource = "builtin" | "plugin" | "skill";

export type CommandDef = {
  name: string;
  description?: string;
  args?: string;
  source?: CommandSource;
  subcommands?: CommandSubDef[];
};

export type LocalResult =
  | { type: "text"; value: string }
  /** Handled — emit no assistant bubble. Lets a command drive the UI
   *  itself (e.g. /compact which replaces the thread with the post-compact
   *  transcript via `thread.reset` and appends its own display bubble) —
   *  the adapter yields only a bare status snapshot in response. */
  | { type: "silent" }
  | { type: "skip" }
  /** Handled — then immediately kick off a new agent turn with `value` as the
   *  user message, run in the CURRENT mode (CC `onDone(msg, {shouldQuery})`
   *  parity; used by `/plan <description>` to enter plan mode and start a
   *  planning turn in one step). */
  | { type: "query"; value: string }
  | { type: "jsx"; value: ReactNode };

/** Runtime context passed to every builtin command's `call`. The dispatcher
 *  populates this from the REPL state — commands use only the fields they
 *  need (the optional callbacks are no-ops when omitted). */
export type LocalJSXContext = {
  sessionId: string;
  runtimeRef?: { current: any };
  onSwitchSession?: (id: string) => void;
  onNewSession?: () => void;
  onClearThread?: () => void;
  onPersonaChange?: (id: string) => void;
};

export type BuiltinCommandModule = {
  meta: CommandDef & { name: string };
  /** Per-command handler. Returns a discriminated union member (skip/silent/
   *  text/jsx); `text` may also be the bare-minimum `{ type: "text"; value }`.
   *  We accept the structural shape rather than the strict discriminated
   *  union so command files don't have to repeat the type tag. */
  call: (args: string, context: LocalJSXContext) => Promise<LocalResult | { type: string; value?: string }> | LocalResult | { type: string; value?: string };
};

type ResolvedModule = BuiltinCommandModule;

// ── Builtins ────────────────────────────────────────────────────────────────
// Static import so the modules register their side effects and so the
// dispatch table below can name them by reference.
import * as agents from "./agents.js";
import * as clear from "./clear.js";
import * as compact from "./compact.js";
import * as cron from "./cron.js";
import * as effort from "./effort.js";
import * as help from "./help.js";
import * as memory from "./memory.js";
import * as model from "./model.js";
import * as newCmd from "./new.js";
import * as permissions from "./permissions.js";
import * as persona from "./persona.js";
import * as plan from "./plan.js";
import * as plugin from "./plugin.js";
import * as session from "./session.js";
import * as skill from "./skill.js";
import * as stats from "./stats.js";
import * as tasks from "./tasks.js";
import * as usage from "./usage.js";

/** Wrap a `call` export as a builtin module. Args are an `args`-hint string
 *  the picker renders, plus an optional subcommand list. */
function builtin(
  name: string,
  description: string,
  mod: { call: BuiltinCommandModule["call"] },
  opts: { args?: string; subcommands?: CommandSubDef[] } = {},
): ResolvedModule {
  return {
    meta: {
      name,
      description,
      source: "builtin",
      ...(opts.args ? { args: opts.args } : {}),
      ...(opts.subcommands ? { subcommands: opts.subcommands } : {}),
    },
    call: mod.call,
  };
}

const BUILTINS: ResolvedModule[] = [
  builtin("/clear", "Clear the conversation history and free up context", clear),
  builtin("/compact", "Clear conversation history but keep a summary in context", compact, { args: "[focus]" }),
  builtin("/plan", "Enable plan mode or view the current session plan", plan, { args: "[open|<description>]" }),
  builtin("/help", "List available slash commands", help),
  builtin("/new", "Start a new session", newCmd),
  builtin("/session", "Switch to or create a session", session, { args: "<id>" }),
  builtin("/agents", "Open the agent switcher", agents),
  builtin("/tasks", "Manage background tasks", tasks),
  builtin("/cron", "Manage scheduled jobs", cron, {
    subcommands: [
      { name: "list", description: "List scheduled jobs" },
      { name: "add", args: "<cron> <cmd>", description: "Schedule a command" },
      { name: "remove", args: "<id>", description: "Remove a scheduled job" },
    ],
  }),
  builtin("/memory", "Search, list, or add to long-term memory", memory, {
    subcommands: [
      { name: "search", args: "<query>", description: "Search memory entries" },
      { name: "add", args: "<content>", description: "Add a memory entry" },
      { name: "list", description: "List recent memory entries" },
    ],
  }),
  builtin("/model", "Switch the AI model", model),
  builtin("/effort", "Set effort level for model usage", effort, { args: "[low|medium|high|max|auto]" }),
  builtin("/permissions", "Open the permissions screen", permissions, {
    subcommands: [
      { name: "list", description: "List current rules" },
      { name: "add", args: "<rule>", description: "Allow a tool/command" },
      { name: "remove", args: "<rule>", description: "Remove a rule" },
    ],
  }),
  builtin("/persona", "Switch persona", persona, {
    subcommands: [
      { name: "list", description: "List available personas" },
      { name: "set", args: "<id>", description: "Switch to persona" },
    ],
  }),
  builtin("/plugin", "Manage plugins", plugin, {
    subcommands: [
      { name: "list", description: "List installed plugins" },
      { name: "install", args: "<name>", description: "Install a plugin" },
      { name: "remove", args: "<name>", description: "Remove a plugin" },
    ],
  }),
  builtin("/skill", "Browse or run a skill", skill, {
    subcommands: [
      { name: "list", description: "List available skills" },
      { name: "run", args: "<name>", description: "Run a skill" },
    ],
  }),
  builtin("/stats", "Show token and cost statistics", stats),
  builtin("/usage", "Show usage info", usage),
];

// Optional runtime contributors (plugins / skills). The provider calls
// `addExternalCommand` at startup; reads of `getCommandDefs` then see them.
const EXTERNALS: ResolvedModule[] = [];

/** Register an externally-provided command (plugin / skill). Returns a
 *  disposer so callers can unregister on plugin unload. */
export function addExternalCommand(mod: BuiltinCommandModule): () => void {
  EXTERNALS.push(mod);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const i = EXTERNALS.indexOf(mod);
    if (i >= 0) EXTERNALS.splice(i, 1);
  };
}

/** Defs shown in the `/` autocomplete popup. Result is stable across calls
 *  for the same builtin + external set, so React `useMemo([getCommandDefs()])`
 *  doesn't churn. */
export function getCommandDefs(): CommandDef[] {
  return [...BUILTINS, ...EXTERNALS].map(({ meta }) => meta);
}

/** Look up a builtin or external module by its slash name (e.g. "/compact").
 *  Returns undefined if no such command is registered. */
export function findCommand(name: string): ResolvedModule | undefined {
  const n = name.startsWith("/") ? name : `/${name}`;
  return [...BUILTINS, ...EXTERNALS].find((m) => m.meta.name === n);
}

/** Filter + rank `defs` against the user's typed text (typically the
 *  composer text, which still includes the leading `/`). An empty query
 *  returns `defs` in their registry order. */
export function rankCommandDefs(query: string, defs: CommandDef[]): CommandDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return defs;
  const name = q.startsWith("/") ? q.slice(1) : q;
  if (!name) return defs;
  const prefixHits: CommandDef[] = [];
  const nameHits: CommandDef[] = [];
  const descHits: CommandDef[] = [];
  for (const d of defs) {
    const cmdName = d.name.slice(1).toLowerCase();
    if (cmdName.startsWith(name)) prefixHits.push(d);
    else if (cmdName.includes(name)) nameHits.push(d);
    else if (d.description?.toLowerCase().includes(name)) descHits.push(d);
  }
  return [...prefixHits, ...nameHits, ...descHits];
}

/** Dispatch a typed command string (`/compact focus on tests`) to its
 *  builtin / external handler. Returns the handler's result, or a usage
 *  string when the command name is unknown. */
export async function dispatchCommand(
  raw: string,
  context: LocalJSXContext,
): Promise<LocalResult> {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return { type: "skip" };
  const parts = trimmed.slice(1).split(/\s+/);
  const name = parts[0]?.toLowerCase();
  if (!name) return { type: "skip" };
  const mod = findCommand(`/${name}`);
  if (!mod) return { type: "text", value: `Unknown command: /${name}` };
  const args = parts.slice(1).join(" ");
  try {
    const out = await mod.call(args, context);
    // command files return either the strict LocalResult discriminated
    // union or the looser `{ type; value? }` shape — normalise to skip.
    if (!out) return { type: "skip" };
    if (out.type === "text") return { type: "text", value: out.value ?? "" };
    if (out.type === "skip" || out.type === "silent" || out.type === "jsx" || out.type === "query") return out as LocalResult;
    return { type: "skip" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { type: "text", value: `⚠ /${name} failed: ${msg}` };
  }
}