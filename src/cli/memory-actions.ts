/** CLI memory wrappers — delegate to the active provider via the
 *  MemoryProvider ABC. Works with the built-in mem0 implementation
 *  and any community plugin that supplies the optional CRUD methods. */

import type { ProviderContext } from "@/services/providers/memory-provider.js";

async function ctxOf(sessionId: string): Promise<ProviderContext> {
  return { sessionId };
}

async function activeProvider() {
  const { getActiveProvider } = await import("@/services/providers/memory-provider.js");
  return getActiveProvider();
}

function noProviderMsg(): string {
  return "No memory plugin installed. Run `lucky plugin install <name>` (e.g. `mem0`).";
}

export async function addMemory(sessionId: string, content: string | string[], metadata?: Record<string, unknown>) {
  const p = await activeProvider();
  if (!p?.addMemory) throw new Error(noProviderMsg());
  return p.addMemory(await ctxOf(sessionId), content, metadata);
}

export async function searchMemory(sessionId: string, query: string, limit?: number) {
  const p = await activeProvider();
  if (!p?.searchMemory) throw new Error(noProviderMsg());
  return p.searchMemory(await ctxOf(sessionId), query, limit);
}

export async function listMemory(sessionId: string, limit?: number) {
  const p = await activeProvider();
  if (!p?.listMemory) throw new Error(noProviderMsg());
  return p.listMemory(await ctxOf(sessionId), limit);
}

export async function updateMemory(sessionId: string, id: string, content: string) {
  const p = await activeProvider();
  if (!p?.updateMemory) throw new Error(noProviderMsg());
  return p.updateMemory(await ctxOf(sessionId), id, content);
}

export async function deleteMemory(sessionId: string, id: string) {
  const p = await activeProvider();
  if (!p?.deleteMemory) throw new Error(noProviderMsg());
  return p.deleteMemory(await ctxOf(sessionId), id);
}

export async function deleteAllMemories(sessionId: string) {
  const p = await activeProvider();
  if (!p?.deleteAllMemories) throw new Error(noProviderMsg());
  return p.deleteAllMemories(await ctxOf(sessionId));
}

export async function getMemory(id: string) {
  const p = await activeProvider();
  if (!p?.getMemory) throw new Error(noProviderMsg());
  return p.getMemory(await ctxOf("main"), id);
}

export async function getMemoryHistory(id: string) {
  const p = await activeProvider();
  if (!p?.getMemoryHistory) throw new Error(noProviderMsg());
  return p.getMemoryHistory(await ctxOf("main"), id);
}