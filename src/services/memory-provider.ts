/** MemoryProvider ABC — Hermes Agent's Layer 4 ("External Provider").
 *
 *  Built-in memory layers (bounded MD notes → Layer 1, LangGraph
 *  checkpoints → Layer 2, skills → Layer 3) ALWAYS run. An external
 *  Provider rides on top, providing cross-session semantic recall,
 *  user modelling, dialectic reasoning, etc. ONE provider is active
 *  at a time (Hermes design: one amplifier on the stack).
 *
 *  The hooks fire from the agent's main loop and the bootstrap /
 *  request paths — see `provider-hooks.ts` for the wiring. The
 *  Provider is optional: when none is registered the agent runs
 *  exactly as before. Mem0 is the default implementation shipped in
 *  `mem0-provider.ts`; alternative Providers (Honcho, Hindsight,
 *  custom) live in their own files and are switched via
 *  `registerProvider()`.
 *
 *  Lifecycle (matches Hermes):
 *    - initialize()        — once, at startup
 *    - on_turn_start       — every user message, before LLM call
 *    - prefetch            — sync, inject per-call context
 *    - queue_prefetch      — async, fire-and-forget preheat
 *    - sync_turn           — after assistant message committed
 *    - on_memory_write     — when MD notes are mutated
 *    - on_pre_compress     — before each compact pass
 *    - on_delegation       — task/cron context load
 *    - on_session_end      — when the session dir is deleted/reset
 *    - system_prompt_block — static block injected once per build
 *
 *  Tool integration:
 *    get_tool_schemas() / handle_tool_call() surface provider-specific
 *    tools to the agent (semantic search, dialectic reasoning, etc.).
 *    They're registered alongside the builtins and use the same
 *    interrupt + approval flow. */

import type { BaseMessage } from "@langchain/core/messages";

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
 *  to the `ProviderTool` so semantic-search returns show their
 *  provenance. Both are optional — Providers can return only one. */
export interface ProviderPrefetch {
  block?: string;
  matches?: Array<{ id: string; text: string; score?: number }>;
}

/** Schema descriptor for the interactive setup UI (mirrors Hermes'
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

/** Tool schema exposed to the LLM. Provider tools run alongside the
 *  builtins (memory_*, bash, etc.) and use the same interrupt +
 *  approval pipeline. The `runtime` flag tells the agent loop that
 *  this tool is provider-owned (so the provider's handle_tool_call
 *  dispatches it). */
export interface ProviderToolSchema {
  name: string;
  description: string;
  schema: unknown; // zod schema in JSON-Schema-ish shape
  riskLevel: "low" | "medium" | "high";
}

export abstract class MemoryProvider {
  /** Display name for logs / UI ("mem0", "honcho", ...). */
  abstract name(): string;
  /** Cheap probe — should NOT touch the network. Used at startup to
   *  decide whether to register this provider or fall back to none. */
  abstract is_available(): Promise<boolean>;
  /** Idempotent — bring the provider online (load embedder model,
   *  open DB handles, register tools, etc.). Throws when the
   *  provider can't come up; the bootstrap then runs without it. */
  abstract initialize(): Promise<void>;

  /** Tool schemas the provider contributes to the agent's tool list.
   *  Empty array = no extra tools (Provider is read-only from the
   *  agent's perspective). */
  abstract get_tool_schemas(): ProviderToolSchema[];
  /** Dispatch a provider tool call. The provider routes by `name` and
   *  returns a string result that goes back to the LLM. */
  abstract handle_tool_call(name: string, args: Record<string, unknown>, ctx: ProviderContext): Promise<string>;

  /** Configuration UI schema. The user fills these via
   *  `lucky memory setup`. */
  abstract get_config_schema(): ProviderConfigField[];
  /** Persist user-supplied config (write to disk, env, etc.). */
  abstract save_config(config: Record<string, unknown>): Promise<void>;

  /** Static block injected into the system prompt once per build.
   *  Return "" to skip. Hermes calls this `system_prompt_block`. */
  abstract system_prompt_block(ctx: ProviderContext): Promise<string>;
  /** Recall relevant context for `query` and return it as a block to
   *  merge into the system prompt + matches for tool provenance.
   *  Called synchronously on the request path so latency matters;
   *  implementations should cache + bound. */
  abstract prefetch(ctx: ProviderContext, query: string): Promise<ProviderPrefetch>;

  // Optional hooks (Providers override only what they need) ──────

  /** Fire-and-forget preheat for the next turn after the current one
   *  completes. Use this for expensive embedding / indexing work
   *  that doesn't need to land on the request path. */
  queue_prefetch?(ctx: ProviderContext, query: string): Promise<void>;
  /** Once per user turn, before the LLM call. Providers use this to
   *  refresh per-session state. */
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
  /** When the session is deleted or reset. Provider can drop its
   *  per-session caches. */
  on_session_end?(ctx: ProviderContext, messages?: BaseMessage[]): Promise<void>;
}

// ── Registry ────────────────────────────────────────────────────────

let _active: MemoryProvider | null = null;
const _registered = new Map<string, MemoryProvider>();

/** Register a provider implementation. Called by the bootstrap when
 *  config.memory.provider matches the provider's `name()`. */
export function registerProvider(p: MemoryProvider): void {
  _registered.set(p.name(), p);
}

/** Set the active provider. Called after `initialize()` succeeds.
 *  Only ONE provider may be active at a time — Hermes design. */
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