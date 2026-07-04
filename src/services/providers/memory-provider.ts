/** MemoryProvider ABC — pluggable hook backend for the active external
 *  memory amplifier (mem0 by default, Honcho/Hindsight/etc. later).
 *
 *  Built-in memory layers (bounded MD notes, LangGraph checkpoints,
 *  skills) ALWAYS run and own their tool definitions directly in
 *  `src/agents/tools.ts`. The Provider rides on top and contributes
 *  LIFECYCLE HOOKS only — no tools, no builtins.
 *
 *  The hooks fire from the agent's main loop and the bootstrap /
 *  request paths — see `provider-hooks.ts` for the wiring. The
 *  Provider is optional: when none is registered the agent runs
 *  exactly as before. ONE provider is active at a time (one
 *  amplifier on the stack). */

import type { BaseMessage } from "@langchain/core/messages";
import type { PhaseReporter } from "@/utils/logger.js";

/** Context handed to every hook call. Sessions are the natural
 *  scope; userId is reserved for Providers that model cross-session
 *  identity (Honcho). */
export interface ProviderContext {
  sessionId: string;
  userId?: string;
  /** Optional task/cron context, when the call originated from a
   *  scheduled job rather than the chat path. */
  taskContext?: { type: "task" | "cron"; taskId: string };
}

/** What `prefetch` returns. The agent loop merges `block` into the
 *  system prompt right before the LLM call, and exposes `matches`
 *  to the tool result so semantic-search returns show their
 *  provenance. Both are optional — Providers can return only one. */
export interface ProviderPrefetch {
  block?: string;
  matches?: Array<{ id: string; text: string; score?: number }>;
}

/** Schema descriptor for the interactive setup UI
 *  `get_config_schema`). Rendered as a form by `lucky memory setup`
 *  and stored under `memory.provider.<name>.config` in
 *  `~/.lucky/config.json`. */
export interface ProviderConfigField {
  key: string;
  type: "string" | "number" | "boolean" | "select";
  label: string;
  required?: boolean;
  default?: unknown;
  options?: Array<{ value: string; label: string }>;
  secret?: boolean;
  hint?: string;
}

/** Tool schema a Provider contributes. `registerProviderTools` in
 *  agents/tools.ts converts these into LangChain StructuredTools whose
 *  handlers delegate to `provider.handle_tool_call`. Built-in core
 *  tools (memory_md_*, bash, etc.) live directly in tools.ts — only
 *  Provider-owned tools go through this interface. */
export interface ProviderToolSchema {
  name: string;
  description: string;
  schema: unknown;
  riskLevel: "low" | "medium" | "high";
}

export abstract class MemoryProvider {
  /** Display name for logs / UI ("mem0", "honcho", ...). */
  abstract name(): string;
  /** Cheap probe — should NOT touch the network. Used at startup to
   *  decide whether to register this provider or fall back to none. */
  abstract is_available(): Promise<boolean>;
  /** Idempotent — bring the provider online (load embedder model,
   *  open DB handles, etc.). Throws when the provider can't come
   *  up; the bootstrap then runs without it. */
  abstract initialize(reporter?: PhaseReporter): Promise<void>;

  /** Configuration UI schema. The user fills these via
   *  `lucky memory setup`. */
  abstract get_config_schema(): ProviderConfigField[];
  /** Persist user-supplied config (write to disk, env, etc.). */
  abstract save_config(config: Record<string, unknown>): Promise<void>;

  /** Tool schemas this Provider contributes to the agent's tool list.
   *  Consumed by `registerProviderTools` after activation. Empty array
   *  = no Provider-specific tools (built-ins still available). */
  abstract get_tool_schemas(): ProviderToolSchema[];
  /** Dispatch a Provider-owned tool call. The agent routes by name
   *  through `registerProviderTools` — actual logic lives here. */
  abstract handle_tool_call(name: string, args: Record<string, unknown>, ctx: ProviderContext): Promise<string>;

  /** Static block injected into the system prompt once per build.
   *  Return "" to skip. */
  abstract system_prompt_block(ctx: ProviderContext): Promise<string>;
  /** Recall relevant context for `query` and return it as a block to
   *  merge into the system prompt + matches for tool provenance.
   *  Called synchronously on the request path so latency matters;
   *  implementations should cache + bound. */
  abstract prefetch(ctx: ProviderContext, query: string): Promise<ProviderPrefetch>;

  // Optional hooks (Providers override only what they need) ──────

  /** Fire-and-forget preheat for the next turn after the current one
   *  completes. */
  queue_prefetch?(ctx: ProviderContext, query: string): Promise<void>;
  /** Once per user turn, before the LLM call. */
  on_turn_start?(ctx: ProviderContext): Promise<void>;
  /** Once after the assistant message is committed. */
  sync_turn?(ctx: ProviderContext, user: string, assistant: string): Promise<void>;
  /** When MEMORY.md / USER.md are mutated. Providers can mirror to
   *  their own store (Honcho writes a peer card, etc.). */
  on_memory_write?(ctx: ProviderContext, target: "memory" | "user", content: string): Promise<void>;
  /** Before each compaction pass (50% / 85% / inline). */
  on_pre_compress?(ctx: ProviderContext, currentTokens: number, window: number): Promise<void>;
  /** When the agent routes to a task / cron executor. */
  on_delegation?(ctx: ProviderContext, task: { type: string; taskId: string }): Promise<void>;
  /** When the session is deleted or reset. */
  on_session_end?(ctx: ProviderContext, messages?: BaseMessage[]): Promise<void>;
}

// ── Registry ────────────────────────────────────────────────────────

let _active: MemoryProvider | null = null;
const _registered = new Map<string, MemoryProvider>();

export function registerProvider(p: MemoryProvider): void {
  _registered.set(p.name(), p);
}

/** Set the active provider. Called after `initialize()` succeeds.
 *  Only ONE provider may be active at a time — one amplifier on the stack. */
export function activateProvider(name: string): boolean {
  const p = _registered.get(name);
  if (!p) return false;
  _active = p;
  return true;
}

export function getActiveProvider(): MemoryProvider | null {
  return _active;
}

export function deactivateProvider(): void {
  _active = null;
}

export function listProviders(): MemoryProvider[] {
  return [..._registered.values()];
}

/** Reset the registry — used by tests and by `lucky memory setup`
 *  when the user picks a different provider. */
export function _resetProvidersForTest(): void {
  _registered.clear();
  _active = null;
}

/** Initialize the active provider. No-op when no provider is registered. */
export async function initMemory(reporter?: PhaseReporter): Promise<void> {
  const p = getActiveProvider();
  if (!p) return;
  await p.initialize(reporter);
}