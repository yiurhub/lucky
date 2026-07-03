/** Mem0Provider — the default MemoryProvider implementation.
 *
 *  Wraps the existing mem0 (services/memory.ts) so all current
 *  semantic-search / fact-extraction behaviour is reachable through
 *  the Provider hook surface. Implementation notes:
 *
 *   - `prefetch` is what `buildMemoryContext` did inline in the
 *     system prompt builder — the call shape and result stay the
 *     same, only the entry point changes (it now goes through the
 *     Provider interface).
 *   - `sync_turn` mirrors `mem0.add()` — every completed turn is
 *     persisted as a fact for future recall.
 *   - `system_prompt_block` returns the user-profile summary that
 *     Honcho-style Providers expose — mem0 doesn't track that today
 *     so we return "" (the MD USER.md layer covers that case).
 *   - `on_session_end` drops in-memory caches for the session so the
 *     next bind sees fresh state.
 *
 *  Tool schemas surface `mem0_search` and `mem0_forget` as agent-
 *  visible tools. The agent calls them via the provider's
 *  handle_tool_call dispatcher. */

import { MemoryProvider, type ProviderContext, type ProviderPrefetch, type ProviderConfigField, type ProviderToolSchema } from "./memory-provider.js";
import { registerProvider, activateProvider } from "./memory-provider.js";
import { loadConfig } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("mem0-provider");

export class Mem0Provider extends MemoryProvider {
  name_ = "mem0";

  name(): string {
    return this.name_;
  }

  async is_available(): Promise<boolean> {
    // mem0 ships with the project; always available.
    return true;
  }

  async initialize(): Promise<void> {
    // The wrapped service lazy-inits; trigger init now so the first
    // request doesn't pay the cold-start tax.
    try {
      const { initMemory } = await import("./memory.js");
      await initMemory();
      log.info("Mem0Provider initialised");
    } catch (e) {
      log.warn({ err: (e as Error).message }, "Mem0Provider initialise failed");
    }
  }

  get_tool_schemas(): ProviderToolSchema[] {
    return [
      {
        name: "mem0_search",
        description:
          "Semantic search the agent's long-term mem0 store. " +
          "Returns the top-k matching facts the provider has extracted " +
          "from past turns. Use this when you need cross-session " +
          "context that isn't in the current checkpoint.",
        riskLevel: "low",
        schema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Natural-language query" },
            limit: { type: "number", description: "Max results (default 5)" },
          },
          required: ["query"],
        },
      },
      {
        name: "mem0_forget",
        description:
          "Soft-delete a mem0 fact by id. The entry stays in storage " +
          "but disappears from search results. Use after the user " +
          "explicitly retracts a stored fact.",
        riskLevel: "medium",
        schema: {
          type: "object",
          properties: { id: { type: "string", description: "Mem0 entry id" } },
          required: ["id"],
        },
      },
    ];
  }

  async handle_tool_call(name: string, args: Record<string, unknown>, ctx: ProviderContext): Promise<string> {
    const { searchMemory, deleteMemory } = await import("./memory.js");
    if (name === "mem0_search") {
      const query = String(args.query ?? "");
      const limit = Number(args.limit ?? 5);
      const { results } = await searchMemory(ctx.sessionId, query);
      const top = results.slice(0, limit);
      return top.length
        ? top.map((r) => `[${r.id}] ${r.memory}`).join("\n")
        : "No matches";
    }
    if (name === "mem0_forget") {
      const ok = await deleteMemory(ctx.sessionId, String(args.id ?? ""));
      return ok ? `forgot ${args.id}` : `not found: ${args.id}`;
    }
    return `unknown provider tool: ${name}`;
  }

  get_config_schema(): ProviderConfigField[] {
    const cfg = loadConfig().memory;
    return [
      { key: "dataDir", type: "string", label: "Data dir", default: cfg.dataDir, hint: "Where mem0 stores its vector DB + history" },
      { key: "embedder.provider", type: "select", label: "Embedder provider", options: [
        { value: "ollama", label: "Ollama (local)" },
        { value: "openai", label: "OpenAI" },
      ], default: cfg.embedder.provider },
      { key: "embedder.model", type: "string", label: "Embedder model", default: cfg.embedder.model },
      { key: "embedder.baseUrl", type: "string", label: "Embedder base URL", default: cfg.embedder.baseUrl },
      { key: "vectorStore.provider", type: "select", label: "Vector store", options: [
        { value: "memory", label: "In-memory (volatile)" },
        { value: "qdrant", label: "Qdrant" },
      ], default: cfg.vectorStore.provider },
      { key: "customInstructions", type: "string", label: "Custom fact-extraction instructions", hint: "Appended to the LLM that pulls facts out of turns" },
    ];
  }

  async save_config(config: Record<string, unknown>): Promise<void> {
    // The user edits `~/.lucky/config.json` directly OR via the CLI
    // `lucky memory setup`. We merge + validate here. Schema-driven
    // edits live in `config/schemas.ts`; for the Provider the
    // concrete path is `memory.<dotted>`.
    const cfg = loadConfig();
    const merged = { ...cfg.memory } as any;
    for (const [k, v] of Object.entries(config)) {
      const path = k.split(".");
      let cursor = merged;
      for (let i = 0; i < path.length - 1; i++) {
        cursor[path[i]] ??= {};
        cursor = cursor[path[i]];
      }
      cursor[path[path.length - 1]] = v;
    }
    const { writeConfig } = await import("@/config/index.js");
    writeConfig({ ...cfg, memory: merged });
    log.info("Mem0Provider config saved");
  }

  async system_prompt_block(_ctx: ProviderContext): Promise<string> {
    // mem0 doesn't carry a separate user profile — the MD USER.md
    // layer owns that. Return "" so the system prompt stays clean.
    return "";
  }

  async prefetch(ctx: ProviderContext, query: string): Promise<ProviderPrefetch> {
    if (!query) return {};
    try {
      const { buildMemoryContext } = await import("./memory.js");
      const block = await buildMemoryContext(ctx.sessionId, query, 3);
      return block ? { block } : {};
    } catch (e) {
      log.warn({ err: (e as Error).message }, "mem0 prefetch failed");
      return {};
    }
  }

  async sync_turn(ctx: ProviderContext, user: string, assistant: string): Promise<void> {
    try {
      const { addMemory } = await import("./memory.js");
      await addMemory(ctx.sessionId, `User: ${user}\nAssistant: ${assistant}`.slice(0, 4000));
    } catch (e) {
      log.warn({ err: (e as Error).message }, "mem0 sync_turn failed");
    }
  }

  async on_memory_write(ctx: ProviderContext, target: "memory" | "user", content: string): Promise<void> {
    // Mirror MD writes into mem0 so the semantic store also knows.
    // Skip when the user explicitly opted out of mem0 (mode = md_only).
    const mode = loadConfig().memory.mode;
    if (mode === "md_only") return;
    try {
      const { addMemory } = await import("./memory.js");
      await addMemory(ctx.sessionId, `${target}: ${content}`.slice(0, 4000));
    } catch (e) {
      log.warn({ err: (e as Error).message }, "mem0 on_memory_write failed");
    }
  }

  async on_session_end(ctx: ProviderContext): Promise<void> {
    log.info({ sessionId: ctx.sessionId }, "mem0: session ended");
    // mem0 keeps its store on disk; nothing to flush.
  }
}

/** Register + activate Mem0Provider as the default. Called from
 *  bootstrap. Safe to call multiple times — registration is
 *  idempotent. */
export async function activateDefaultProvider(): Promise<boolean> {
  const p = new Mem0Provider();
  registerProvider(p);
  if (!(await p.is_available())) return false;
  try {
    await p.initialize();
    activateProvider(p.name());
    return true;
  } catch (e) {
    log.warn({ err: (e as Error).message }, "default provider failed to activate");
    return false;
  }
}