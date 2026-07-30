/** Memory provider ABC + registry + init — pluggable hook backend for
 *  the active external memory amplifier (mem0 by default, Honcho/Hindsight/
 *  etc. later). Mirrors hermes `agent/memory_provider.py` (one file for
 *  the ABC and the registry); hook firers live next door in `./hooks.ts`
 *  (hermes `agent/memory_manager.py`); kwargs lifting (`ProviderCallCtx`)
 *  lives there too. ONE provider is active at a time.
 *
 *  Built-in memory layers (MD notes, checkpoints, skills) always run and
 *  own their tool definitions directly in `src/agents/tools.ts`. The
 *  provider rides on top and contributes lifecycle hooks + optional tools.
 *
 *  Naming convention outside the ABC: registry public exports keep lucky's
 *  camelCase project convention (getActiveProvider, activateProvider, …).
 *  Only the ABC method names follow hermes snake_case — that surface is
 *  the alignment, not the API. */

import type { PhaseReporter } from "@/utils/logger.js";
import { DEFAULT_SESSION } from "@/agents/core/state.js";
import type { MemoryItemShape, MemorySearchResult } from "./types.js";

// ────────────────────────────────────────────────────────────────────
// ABC
// ────────────────────────────────────────────────────────────────────

/** Tool schema in OpenAI function-calling format — same shape as hermes.
 *  Providers exposing tools return these from `getToolSchemas()` and the
 *  dispatcher routes calls through `handleToolCall(name, args, kwargs)`. */
export interface ToolSchema {
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] };
}

export interface ProviderPrefetch {
  block?: string;
  matches?: Array<{ id: string; text: string; score?: number }>;
}

export interface ProviderConfigField {
  key: string;
  label?: string;
  description?: string;
  secret?: boolean;
  required?: boolean;
  default?: unknown;
  options?: Array<{ value: string; label: string }>;
  choices?: string[];
  url?: string;
  envVar?: string;
  hint?: string;
  type?: "string" | "number" | "boolean" | "select";
}

/** The kwargs dict every provider method receives. Hermes passes the
 *  same shape through `**kwargs`; lucky promotes it to a typed object
 *  so the providers still see opaque args they can ignore. */
export interface ProviderKwargs {
  sessionId?: string;
  userId?: string;
  parentSessionId?: string;
  platform?: string;
  agentContext?: string;
  agentIdentity?: string;
  agentWorkspace?: string;
  userIdAlt?: string;
  taskContext?: { type: "task" | "cron"; taskId: string };
  reset?: boolean;
  rewound?: boolean;
  [k: string]: unknown;
}

export abstract class MemoryProvider {
  abstract get name(): string;

  abstract is_available(): boolean | Promise<boolean>;

  abstract initialize(sessionId: string, kwargs?: ProviderKwargs): Promise<void> | void;

  abstract getToolSchemas(): ToolSchema[];

  async sync_turn(
    userContent: string,
    assistantContent: string,
    kwargs?: ProviderKwargs & { messages?: Array<Record<string, unknown>> },
  ): Promise<void> {}

  async prefetch(query: string, kwargs?: ProviderKwargs): Promise<ProviderPrefetch> {
    return {};
  }

  async queue_prefetch(query: string, kwargs?: ProviderKwargs): Promise<void> {}

  async system_prompt_block(kwargs?: ProviderKwargs): Promise<string> {
    return "";
  }

  handleToolCall?(toolName: string, args: Record<string, unknown>, kwargs?: ProviderKwargs): Promise<string> | string;

  async shutdown(): Promise<void> {}

  getConfigSchema(): ProviderConfigField[] { return []; }

  async saveConfig(values: Record<string, unknown>, homeDir: string): Promise<void> {}

  backupPaths(): string[] { return []; }

  async on_turn_start(turnNumber: number, message: string, kwargs?: ProviderKwargs): Promise<void> {}

  async on_session_end(messages: Array<Record<string, unknown>>, kwargs?: ProviderKwargs): Promise<void> {}

  async on_session_switch(
    newSessionId: string,
    kwargs?: ProviderKwargs & { parentSessionId?: string; reset?: boolean; rewound?: boolean },
  ): Promise<void> {}

  async on_pre_compress(messages: Array<Record<string, unknown>>, kwargs?: ProviderKwargs): Promise<string> {
    return "";
  }

  async on_delegation(task: string, result: string, kwargs?: ProviderKwargs & { childSessionId?: string }): Promise<void> {}

  async on_memory_write(
    action: "add" | "replace" | "remove",
    target: "memory" | "user",
    content: string,
    kwargs?: ProviderKwargs & { metadata?: Record<string, unknown> },
  ): Promise<void> {}

  async search(kwargs: ProviderKwargs, query: string, limit?: number): Promise<MemorySearchResult> { return { results: [] }; }
  async add(kwargs: ProviderKwargs, content: string | string[], metadata?: Record<string, unknown>): Promise<MemorySearchResult> { return { results: [] }; }
  async get(kwargs: ProviderKwargs, id: string): Promise<MemoryItemShape | null> { return null; }
  async history(kwargs: ProviderKwargs, id: string): Promise<unknown[]> { return []; }
  async list(kwargs: ProviderKwargs, limit?: number): Promise<MemorySearchResult> { return { results: [] }; }
  async update(kwargs: ProviderKwargs, id: string, content: string, metadata?: Record<string, unknown>): Promise<string> { return ""; }
  async delete(kwargs: ProviderKwargs, id: string): Promise<boolean> { return false; }
  async deleteAll(kwargs: ProviderKwargs): Promise<boolean> { return false; }
}

// ────────────────────────────────────────────────────────────────────
// Registry — mirrors hermes `plugins/memory/__init__.py` API.
// ────────────────────────────────────────────────────────────────────

let _active: MemoryProvider | null = null;
const _registered = new Map<string, MemoryProvider>();

export function registerProvider(p: MemoryProvider): void {
  _registered.set(p.name, p);
}

export function activateProvider(name: string): boolean {
  const p = _registered.get(name);
  if (!p) return false;
  _active = p;
  return true;
}

export function getActiveProvider(): MemoryProvider | null { return _active; }
export function deactivateProvider(): void { _active = null; }
export function hasActiveProvider(): boolean { return _active !== null; }

export function listMemoryProviders(): string[] {
  return [..._registered.keys()].sort();
}

export function loadMemoryProvider(name: string): MemoryProvider | null {
  return _registered.get(name) ?? null;
}

export function _resetProvidersForTest(): void {
  _registered.clear();
  _active = null;
}

export async function initMemory(_reporter?: PhaseReporter): Promise<void> {
  const p = getActiveProvider();
  if (!p) return;
  await p.initialize(DEFAULT_SESSION, {});
}