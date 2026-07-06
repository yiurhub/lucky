/** Local memory provider — default `MemoryProvider` impl backed by
 *  better-sqlite3. Pure local: no cloud, no embedder, no LLM. Search
 *  is plain LIKE; semantic search is left to community plugins
 *  installed via `lucky plugin install`.
 *
 *  Provider name is still "mem0" so `config.memory.provider = "mem0"`
 *  works out of the box; the file is named mem0-provider.ts for the
 *  same reason. The implementation has zero mem0ai dependencies. */

import type { StructuredTool } from "@langchain/core/tools";
import { tool } from "langchain";
import { z } from "zod";
import Database from "better-sqlite3";
import { existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import logger, { type PhaseReporter } from "@/utils/logger.js";
import { loadConfig } from "@/config/index.js";
import {
  MemoryProvider,
  type ProviderContext,
  type ProviderPrefetch,
  type ProviderConfigField,
} from "./memory-provider.js";
import { registerProvider } from "./memory-provider.js";
import type { MemoryItemShape, MemorySearchResult } from "./memory-types.js";

const log = logger("mem0-provider");

interface MemoryRow {
  id: string;
  session_id: string;
  content: string;
  metadata: string | null;
  created_at: number;
}

const dbPath = () => join(loadConfig().memory.dataDir, "local-memory.db");
let db: Database.Database | null = null;

function openDb(): Database.Database {
  if (db) return db;
  const path = dbPath();
  mkdirSync(dirname(path), { recursive: true });
  db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_session ON memories(session_id);
    CREATE INDEX IF NOT EXISTS idx_created ON memories(created_at);
  `);
  return db;
}

function rowToItem(row: MemoryRow): MemoryItemShape {
  const meta = row.metadata ? JSON.parse(row.metadata) : undefined;
  return {
    id: row.id,
    memory: row.content,
    ...(meta ? { metadata: meta } : {}),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

// ── CRUD ─────────────────────────────────────────────────────────

async function addMemoryImpl(ctx: ProviderContext, content: string | string[], metadata?: Record<string, unknown>): Promise<MemorySearchResult> {
  const inputs = Array.isArray(content) ? content : [content];
  const results: MemoryItemShape[] = [];
  const now = Date.now();
  const stmt = openDb().prepare(
    `INSERT INTO memories (id, session_id, content, metadata, created_at) VALUES (?, ?, ?, ?, ?)`,
  );
  for (const c of inputs) {
    const id = `m-${now}-${Math.random().toString(36).slice(2, 10)}`;
    stmt.run(id, ctx.sessionId, c, metadata ? JSON.stringify(metadata) : null, now);
    results.push({ id, memory: c, ...(metadata ? { metadata } : {}), createdAt: new Date(now).toISOString() });
  }
  return { results };
}

async function searchMemoryImpl(ctx: ProviderContext, query: string, limit = 5): Promise<MemorySearchResult> {
  if (!query) return { results: [] };
  const rows = openDb().prepare(
    `SELECT * FROM memories WHERE session_id = ? AND content LIKE ? ORDER BY created_at DESC LIMIT ?`,
  ).all(ctx.sessionId, `%${query}%`, limit) as MemoryRow[];
  return { results: rows.map(rowToItem) };
}

async function getMemoryImpl(_ctx: ProviderContext, id: string): Promise<MemoryItemShape | null> {
  const row = openDb().prepare(`SELECT * FROM memories WHERE id = ?`).get(id) as MemoryRow | undefined;
  return row ? rowToItem(row) : null;
}

async function getMemoryHistoryImpl(_ctx: ProviderContext, id: string): Promise<unknown[]> {
  // Local impl has no edit history; return empty. Community plugins
  // with versioned storage override this.
  void id;
  return [];
}

async function listMemoryImpl(ctx: ProviderContext, limit = 100): Promise<MemorySearchResult> {
  const rows = openDb().prepare(
    `SELECT * FROM memories WHERE session_id = ? ORDER BY created_at DESC LIMIT ?`,
  ).all(ctx.sessionId, limit) as MemoryRow[];
  return { results: rows.map(rowToItem) };
}

async function updateMemoryImpl(_ctx: ProviderContext, id: string, content: string): Promise<string> {
  const r = openDb().prepare(`UPDATE memories SET content = ? WHERE id = ?`).run(content, id);
  return r.changes > 0 ? id : "";
}

async function deleteMemoryImpl(_ctx: ProviderContext, id: string): Promise<boolean> {
  const r = openDb().prepare(`DELETE FROM memories WHERE id = ?`).run(id);
  return r.changes > 0;
}

async function deleteAllMemoriesImpl(ctx: ProviderContext): Promise<boolean> {
  openDb().prepare(`DELETE FROM memories WHERE session_id = ?`).run(ctx.sessionId);
  return true;
}

// ── Tools (used by the agent; same shape as the old mem0 tools) ──

const searchTool = tool(
  async ({ query, limit = 5 }: { query: string; limit?: number }, config?: any) => {
    const ctx = { sessionId: config?.configurable?.sessionId ?? "main" };
    const { results } = await searchMemoryImpl(ctx, query, limit);
    return results.length
      ? results.map((r) => `[${r.id}] ${r.memory}`).join("\n")
      : "No memories";
  },
  {
    name: "memory_search",
    description: "Search the agent's long-term memory for entries containing the given query. Local SQLite LIKE match — not semantic.",
    schema: z.object({
      query: z.string().describe("Query text to search for."),
      limit: z.number().optional().describe("Max results (default 5)."),
    }),
  },
);

const addTool = tool(
  async ({ content, contents }: { content?: string; contents?: string[] }, config?: any) => {
    const ctx = { sessionId: config?.configurable?.sessionId ?? "main" };
    const batch = Array.isArray(contents) ? contents.map(String).filter(Boolean) : null;
    const single = typeof content === "string" && content.trim() ? content : null;
    if (!batch && !single) {
      return JSON.stringify({ ok: false, error: "missing_input", hint: "provide `content` (string) or `contents` (string[])" });
    }
    const { results } = await addMemoryImpl(ctx, batch ?? single!);
    const ids = results.map((r) => r.id);
    return JSON.stringify({ ok: true, count: ids.length, ids, idsCsv: ids.join(", ") });
  },
  {
    name: "memory_add",
    description: "Persist information to the agent's long-term memory. Local SQLite — data lives at ~/.lucky/memory/local-memory.db.",
    schema: z.object({
      content: z.string().optional().describe("A single fact to store."),
      contents: z.array(z.string()).optional().describe("Multiple facts to store at once."),
    }),
  },
);

const updateTool = tool(
  async ({ id, content }: { id: string; content: string }, config?: any) => {
    const ctx = { sessionId: config?.configurable?.sessionId ?? "main" };
    const newId = await updateMemoryImpl(ctx, id, content);
    return newId ? `Memory updated.` : JSON.stringify({ ok: false, error: "update_failed", hint: "id not found" });
  },
  {
    name: "memory_update",
    description: "Update an existing memory entry by id.",
    schema: z.object({
      id: z.string().describe("ID of the existing memory entry."),
      content: z.string().describe("The new content."),
    }),
  },
);

const deleteTool = tool(
  async ({ ids, all }: { ids?: string[]; all?: boolean }, config?: any) => {
    const ctx = { sessionId: config?.configurable?.sessionId ?? "main" };
    if (!all && (!ids || ids.length === 0)) {
      return JSON.stringify({ ok: false, error: "missing_input", hint: "provide `ids` or `all: true`" });
    }
    if (all) {
      const ok = await deleteAllMemoriesImpl(ctx);
      return ok ? "All memories for this session deleted" : JSON.stringify({ ok: false, error: "delete_failed" });
    }
    const results = await Promise.all(ids!.map((id) => deleteMemoryImpl(ctx, id)));
    const succeeded = results.filter(Boolean).length;
    return `Deleted ${succeeded}/${ids!.length}.`;
  },
  {
    name: "memory_delete",
    description: "Delete memory entries by id, or wipe the session with all:true.",
    schema: z.object({
      ids: z.array(z.string()).optional().describe("IDs to delete."),
      all: z.boolean().optional().describe("Set true to wipe every entry for this session."),
    }),
  },
);

// ── Provider class ───────────────────────────────────────────────

export class Mem0Provider extends MemoryProvider {
  name() { return "mem0"; }

  async is_available(): Promise<boolean> { return true; }

  async initialize(_reporter?: PhaseReporter): Promise<void> {
    openDb();
    log.info("Local memory provider initialised");
  }

  getTools(): StructuredTool[] {
    return [searchTool, addTool, updateTool, deleteTool];
  }

  get_config_schema(): ProviderConfigField[] {
    return [{ key: "dataDir", type: "string", label: "Data dir", default: loadConfig().memory.dataDir }];
  }

  async save_config(_config: Record<string, unknown>): Promise<void> { /* schema is a stub now */ }

  async system_prompt_block(_ctx: ProviderContext): Promise<string> { return ""; }

  async prefetch(ctx: ProviderContext, query: string): Promise<ProviderPrefetch> {
    if (!query) return {};
    const { results } = await searchMemoryImpl(ctx, query, 3);
    if (!results.length) return {};
    return {
      block: ["<memory_context>", "Relevant memories from past conversations:", "", ...results.map((r) => `- ${r.memory}`), "</memory_context>"].join("\n"),
      matches: results.map((r) => ({ id: r.id, text: r.memory })),
    };
  }

  async sync_turn(ctx: ProviderContext, user: string, assistant: string): Promise<void> {
    try { await addMemoryImpl(ctx, `User: ${user}\nAssistant: ${assistant}`.slice(0, 4000)); }
    catch (e) { log.warn({ err: (e as Error).message }, "sync_turn failed"); }
  }

  async on_memory_write(ctx: ProviderContext, target: "memory" | "user", content: string): Promise<void> {
    try { await addMemoryImpl(ctx, `${target}: ${content}`.slice(0, 4000)); }
    catch (e) { log.warn({ err: (e as Error).message }, "on_memory_write failed"); }
  }

  async on_pre_compress(ctx: ProviderContext, _tokens: number, _window: number, older?: any[]): Promise<void> {
    if (!older || older.length < 2) return;
    const blob = older.map((m: any) => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n---\n").slice(0, 4000);
    try { await addMemoryImpl(ctx, `[compressed ${older.length} older messages] ${blob}`); }
    catch (e) { log.warn({ err: (e as Error).message }, "on_pre_compress failed"); }
  }

  // Expose CRUD on the class instance so `getActiveProvider()?.addMemory(...)` works.
  addMemory = addMemoryImpl;
  searchMemory = searchMemoryImpl;
  getMemory = getMemoryImpl;
  getMemoryHistory = getMemoryHistoryImpl;
  listMemory = listMemoryImpl;
  updateMemory = updateMemoryImpl;
  deleteMemory = deleteMemoryImpl;
  deleteAllMemories = deleteAllMemoriesImpl;
}

/** Built-in provider self-registers on import. Community plugins
 *  register at the same name later and override the active provider
 *  (last writer wins, per the plugin-loader spec). */
registerProvider(new Mem0Provider());