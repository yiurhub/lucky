/** Lifecycle hook bus (Claude-Code-aligned).
 *
 *  Plugins register COMMAND-type hooks — external processes that receive a
 *  JSON context on stdin and signal a decision via exit code + stdout. This
 *  is CC's hook protocol, so a CC plugin's `hooks/hooks.json` works unchanged.
 *  The graph nodes fire `runHooks()` at five points:
 *    SessionStart      — top of initSession (once per turn)
 *    UserPromptSubmit  — same place, on the latest human message
 *    PreToolUse        — inside the tools node, before each tool.invoke
 *    PostToolUse       — same place, after each tool.invoke
 *    Stop              — in finalize
 *
 *  Decision protocol (subset of CC's):
 *    exit 2            → BLOCK (stderr is the reason) — PreToolUse/UserPromptSubmit
 *    exit 0 + JSON     → may carry { "decision":"block","reason":… } or
 *                        { "permissionDecision":"deny","permissionDecisionReason":… }
 *    exit 0 + text     → feedback appended to context (informational)
 *    other non-zero    → non-blocking error (logged, never blocks)
 *
 *  Per-handler isolation: a hook throwing, timing out, or returning junk never
 *  blocks the turn unless it explicitly returns a block decision. Same posture
 *  as the MCP client and plugin loader — an optional source never blocks startup. */

import { spawn } from "child_process";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("plugin-hooks");

export type HookEvent = "SessionStart" | "UserPromptSubmit" | "PermissionRequest" | "PreToolUse" | "PostToolUse" | "Stop";
const EVENTS: ReadonlySet<HookEvent> = new Set(["SessionStart", "UserPromptSubmit", "PermissionRequest", "PreToolUse", "PostToolUse", "Stop"]);

interface CommandHook { type: "command"; command: string; timeout?: number }
interface MatcherEntry { matcher?: string; hooks: CommandHook[] }

interface RegisteredHandler {
  plugin: string;
  event: HookEvent;
  matcher?: string;
  hook: CommandHook;
}

const handlers: RegisteredHandler[] = [];

/** Per-event aggregated outcome. `block` short-circuits the originating
 *  action (a tool is skipped / a prompt is replaced with a notice); `append`
 *  adds guidance text to a UserPromptSubmit prompt; `modify` replaces a
 *  PostToolUse result. Observers (SessionStart/Stop) collect nothing.
 *  `permissionDecision` is the PermissionRequest-only verdict — first
 *  hook to emit allow/deny/ask wins. */
export interface HookResult {
  block?: string;
  append?: string;
  modify?: string;
  feedback: string[];
  permissionDecision?: { behavior: "allow" | "deny" | "ask"; reason?: string; updates?: ParsedDecision["permissionUpdates"] };
}

const empty: HookResult = { feedback: [] };

function normalizeConfig(config: unknown): Partial<Record<HookEvent, MatcherEntry[]>> {
  // Accept the file form `{ hooks: { Event: […] } }` or an inline `{ Event: […] }`.
  const root = (config && typeof config === "object" && "hooks" in (config as any))
    ? (config as any).hooks
    : config;
  const out: Partial<Record<HookEvent, MatcherEntry[]>> = {};
  if (!root || typeof root !== "object") return out;
  for (const [event, entries] of Object.entries(root as Record<string, unknown>)) {
    if (!EVENTS.has(event as HookEvent)) continue;
    const list = Array.isArray(entries) ? entries : [entries];
    out[event as HookEvent] = list.filter((e) => e && typeof e === "object") as MatcherEntry[];
  }
  return out;
}

/** Register every command hook in a parsed hooks config under `plugin`. The
 *  config may come from `hooks/hooks.json`, `manifest.hooks` (path → read by
 *  the loader), or an inline record. Idempotent per plugin (re-registering
 *  replaces). */
export function registerPluginHooks(plugin: string, config: unknown): void {
  unregisterPluginHooks(plugin);
  const normalized = normalizeConfig(config);
  let count = 0;
  for (const [event, entries] of Object.entries(normalized)) {
    for (const entry of entries) {
      for (const hook of entry.hooks ?? []) {
        if (hook?.type !== "command" || !hook.command) continue;
        handlers.push({ plugin, event: event as HookEvent, matcher: entry.matcher, hook });
        count++;
      }
    }
  }
  if (count) log.info({ plugin, count }, "registered hooks");
}

export function unregisterPluginHooks(plugin: string): void {
  for (let i = handlers.length - 1; i >= 0; i--) {
    if (handlers[i].plugin === plugin) handlers.splice(i, 1);
  }
}

function matcherMatches(matcher: string | undefined, value: string | undefined): boolean {
  if (!matcher) return true;
  if (!value) return false;
  if (matcher === value) return true;
  try { return new RegExp(matcher).test(value); } catch { return matcher === value; }
}

/** Run one command hook: spawn with shell, write JSON stdin, gather output,
 *  race a timeout. Returns the exit code + captured streams (never throws —
 *  failures become a non-blocking error result). */
function runCommand(command: string, input: object, timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let proc: any;
    try {
      proc = spawn(command, { shell: true, cwd: process.cwd(), env: process.env, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e: any) {
      resolve({ code: -1, stdout: "", stderr: `spawn failed: ${e?.message ?? e}`, timedOut: false });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timer: any;
    let done = false;
    const finish = (code: number | null, timedOut = false) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    };
    timer = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch {}
      finish(null, true);
    }, timeoutMs);
    proc.stdout?.on("data", (d: Buffer) => { stdout += d.toString(); });
    proc.stderr?.on("data", (d: Buffer) => { stderr += d.toString(); });
    proc.on("error", (e: any) => { stderr += e?.message ?? ""; finish(-1, false); });
    proc.on("close", (code: number | null) => finish(code, false));
    try {
      proc.stdin?.end(JSON.stringify(input));
    } catch {
      try { proc.kill(); } catch {}
      finish(-1, false);
    }
  });
}

/** Parse a CC exit-0 stdout payload for a block/modify/permission decision.
 *  Returns { block?, modify?, append?, permissionBehavior? } — all optional.
 *  `permissionBehavior` carries the PermissionRequest variant: allow/deny/ask
 *  + optional reason + rule updates. Lenient: malformed JSON is treated as
 *  plain feedback. */
export interface ParsedDecision {
  block?: string;
  modify?: string;
  append?: string;
  /** PermissionRequest-only. When set, overrides the default canUseTool verdict. */
  permissionBehavior?: "allow" | "deny" | "ask";
  permissionReason?: string;
  /** Optional rule updates the hook wants written back (CC parity). */
  permissionUpdates?: Array<{ type: "addRules" | "removeRules"; destination: string; rules: Array<{ toolName: string; ruleContent?: string }>; behavior: "allow" | "deny" | "ask" }>;
}
function parseDecision(stdout: string): ParsedDecision {
  const trimmed = stdout.trim();
  if (!trimmed) return {};
  let obj: any;
  try { obj = JSON.parse(trimmed); } catch { return { append: trimmed }; }
  if (!obj || typeof obj !== "object") return { append: trimmed };
  const reason = obj.reason ?? obj.permissionDecisionReason ?? obj.message ?? "blocked by hook";
  // CC PermissionRequest — hook returns a verdict directly.
  if (obj.permissionDecision === "allow" || obj.permissionDecision === "deny" || obj.permissionDecision === "ask") {
    return {
      permissionBehavior: obj.permissionDecision,
      permissionReason: String(reason),
      permissionUpdates: Array.isArray(obj.permissionUpdates) ? obj.permissionUpdates : undefined,
    };
  }
  if (obj.decision === "block") return { block: String(reason) };
  if (typeof obj.modifiedToolResult === "string") return { modify: obj.modifiedToolResult };
  if (typeof obj.additionalContext === "string") return { append: obj.additionalContext };
  return { append: trimmed };
}

/** Context shape passed to a hook on stdin (CC-compatible field names). */
export interface HookContext {
  sessionId: string;
  event: HookEvent;
  /** Tool name for PreToolUse/PostToolUse (matcher target). */
  toolName?: string;
  toolInput?: unknown;
  toolResponse?: unknown;
  /** Latest user prompt for UserPromptSubmit. */
  prompt?: string;
}

function transcriptPath(sessionId: string): string {
  return join(getLuckyDir(), "sessions", sessionId, "history.jsonl");
}

/** Fire every hook registered for `event` whose matcher (if any) matches.
 *  Aggregates decisions: the first BLOCK wins; appends/feedback accumulate.
 *  Never throws. */
export async function runHooks(ctx: HookContext): Promise<HookResult> {
  const result: HookResult = { feedback: [] };
  for (const h of handlers) {
    if (h.event !== ctx.event) continue;
    if (!matcherMatches(h.matcher, ctx.toolName)) continue;
    const input = {
      session_id: ctx.sessionId,
      transcript_path: transcriptPath(ctx.sessionId),
      cwd: process.cwd(),
      hook_event_name: ctx.event,
      ...(ctx.toolName ? { tool_name: ctx.toolName } : {}),
      ...(ctx.toolInput !== undefined ? { tool_input: ctx.toolInput } : {}),
      ...(ctx.toolResponse !== undefined ? { tool_response: ctx.toolResponse } : {}),
      ...(ctx.prompt !== undefined ? { prompt: ctx.prompt } : {}),
    };
    const timeoutMs = h.hook.timeout ?? 60_000;
    const { code, stdout, stderr, timedOut } = await runCommand(h.hook.command, input, timeoutMs);
    if (timedOut) {
      log.warn({ plugin: h.plugin, event: ctx.event, timeoutMs }, "hook timed out — non-blocking");
      continue;
    }
    if (code === 2) {
      log.info({ plugin: h.plugin, event: ctx.event }, "hook blocked");
      result.block = (stderr || stdout || "blocked by hook").trim();
      return result; // first block wins
    }
    if (code !== 0) {
      log.warn({ plugin: h.plugin, event: ctx.event, code, stderr: stderr.slice(0, 200) }, "hook non-zero exit — non-blocking");
      continue;
    }
    const dec = parseDecision(stdout);
    if (dec.block) { result.block = dec.block; return result; }
    if (dec.permissionBehavior) {
      result.permissionDecision = { behavior: dec.permissionBehavior, reason: dec.permissionReason, updates: dec.permissionUpdates };
      return result; // first permission verdict wins
    }
    if (dec.append) result.feedback.push(dec.append);
    if (dec.modify) result.modify = dec.modify;
  }
  return result;
}

/** Convenience: whether any hook is registered for an event (lets nodes skip
 *  the await + spawn machinery entirely when the bus is empty). */
export function hasHooks(event?: HookEvent): boolean {
  if (!event) return handlers.length > 0;
  return handlers.some((h) => h.event === event);
}
