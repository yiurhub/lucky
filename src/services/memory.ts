/**
 * Mem0 Memory Service — mem0ai API client
 */
import { MemoryClient } from "mem0ai";
import { InMemoryStore } from "langchain";
import { loadConfig } from "@/config/index.js";

let mem0: MemoryClient;
let ready = false;

async function client(): Promise<MemoryClient | null> {
  if (!ready) {
    const cfg = loadConfig();
    const key = process.env.MEM0_API_KEY || cfg.mem0?.apiKey || "";
    const host = process.env.MEM0_API_URL || cfg.mem0?.host || "https://api.mem0.ai";
    if (!key) { ready = true; return null; }
    mem0 = new MemoryClient({ apiKey: key, host });
    ready = true;
  }
  return mem0;
}

export async function initMemory(): Promise<void> {
  await client();
}

export async function addMemory(content: string, userId = "lucky", metadata?: Record<string, any>): Promise<string> {
  const c = await client(); if (!c) return "";
  try {
    const r = await c.add(
      [{ role: "user", content }],
      { user_id: userId, metadata: metadata || {} },
    );
    return String(r?.[0]?.id || "");
  } catch (e: any) { console.error("Mem0 add:", e.message); return ""; }
}

export async function searchMemory(query: string, limit = 5, userId?: string): Promise<Array<{ id: string; content: string; score?: number }>> {
  try {
    const c = await client(); if (!c) return [];
    const r = await c.search(query, {
      topK: limit,
      filters: userId ? { user_id: userId } : {},
    });
    return (r?.results || []).map((m: any) => ({
      id: m.id,
      content: m.memory || m.content || "",
      score: m.score,
    }));
  } catch { return []; }
}

export async function listMemory(limit = 100, userId?: string): Promise<any[]> {
  try {
    const c = await client(); if (!c) return [];
    const r = await c.getAll(
      userId ? { filters: { user_id: userId } } : {},
    );
    return (r?.results || []).slice(0, limit);
  } catch { return []; }
}

export async function deleteMemory(id: string): Promise<void> {
  const c = await client(); if (!c) return;
  try { await c.delete(id); } catch {}
}

// LangChain integration
export { InMemoryStore };
