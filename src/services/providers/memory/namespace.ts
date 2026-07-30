/** Session-namespaced memory facade (Hermes `memories/<sid>/` parity).
 *  Hermes's per-session directory carries:
 *    facts.jsonl       — extracted facts the user explicitly told the model
 *    archive/          — older turns that aged out of the active window
 *    semantic_cache/   — Q&A cache (lucky uses mem0 instead, no analogue)
 *  lucky's runtime store is mem0 (keyed `agentId: sessionId`), so this
 *  module is a read-side facade: same shape from any caller, regardless
 *  of whether the underlying provider writes to mem0 or to a future
 *  hermes-style flat file. The facade NEVER duplicates writes — it's a
 *  thin pass-through so `knowledge.facts.json` and per-session recall
 *  stay in lockstep with whatever provider is active. */
import type { ProviderPrefetch } from "./provider.js";
import { firePrefetch } from "./hooks.js";

export interface MemoryNamespace {
  /** Session id this namespace is bound to. */
  sessionId: string;
  /** Free-text recall: returns the provider's prefetch block (facts + RAG
   *  hits + episodic references). Hermes equivalence: read
   *  `memories/<sid>/facts.jsonl` + filter by query. */
  recall(query: string, opts?: { limit?: number }): Promise<ProviderPrefetch>;
  /** Stash a user-told fact. Hermes equivalence: append to
   *  `memories/<sid>/facts.jsonl`. The provider decides where it lands. */
  remember(target: "memory" | "user", content: string, metadata?: Record<string, unknown>): Promise<void>;
  /** Forget a fact by content. Hermes equivalence: rewrite
   *  `memories/<sid>/facts.jsonl` minus the matching line. */
  forget(target: "memory" | "user", content: string): Promise<void>;
}

/** Construct a namespace handle for a session. The closure carries the
 *  sessionId so callers don't repeat it on every call. */
export function memoryNamespace(sessionId: string): MemoryNamespace {
  return {
    sessionId,
    async recall(query, opts) {
      const { block } = await firePrefetch({ sessionId }, query);
      void opts;
      return { ...(block ? { block } : {}) };
    },
    async remember(target, content, metadata) {
      const { fireMemoryWrite } = await import("./hooks.js");
      await fireMemoryWrite({ sessionId }, target, content, metadata);
    },
    async forget(target, content) {
      const { fireMemoryWriteAction } = await import("./hooks.js");
      await fireMemoryWriteAction({ sessionId }, "remove", target, content);
    },
  };
}

/** Hermes compatibility listing: enumerate the active session namespaces
 *  so a CLI command (`lucky memory list-namespaces`) can show the user
 *  what memories exist without touching the provider's internals. Reads
 *  from the in-memory `agents` registry — sessions are derived from
 *  there, so a registry refresh (new agent, session switch) immediately
 *  reflects. */
export async function listMemoryNamespaces(): Promise<string[]> {
  const { listAgents } = await import("@/agents/core/registry.js");
  const out = new Set<string>(listAgents().map((a) => a.sessionId));
  try {
    const { listSessions } = await import("@/services/session/sessions.js");
    for (const s of await listSessions()) out.add(s.id);
  } catch { /* sessions module not ready */ }
  return [...out];
}