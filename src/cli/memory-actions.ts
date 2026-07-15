/** CLI memory wrappers — delegate to the active provider via the
 *  MemoryProvider ABC. Works with the built-in mem0 implementation
 *  and any community plugin that supplies the CRUD methods. */

async function activeProvider() {
  const { getActiveProvider } = await import("@/services/providers/memory/provider.js");
  return getActiveProvider();
}

function noProviderMsg(): string {
  return "No memory plugin installed. Run `lucky plugin install <name>` (e.g. `mem0`).";
}

const kwargsOf = (sessionId: string) => ({ sessionId });

export async function addMemory(sessionId: string, content: string | string[], metadata?: Record<string, unknown>) {
  const p = await activeProvider();
  if (!p) throw new Error(noProviderMsg());
  return p.add(kwargsOf(sessionId), content, metadata);
}

export async function searchMemory(sessionId: string, query: string, limit?: number) {
  const p = await activeProvider();
  if (!p) throw new Error(noProviderMsg());
  return p.search(kwargsOf(sessionId), query, limit);
}

export async function listMemory(sessionId: string, limit?: number) {
  const p = await activeProvider();
  if (!p) throw new Error(noProviderMsg());
  return p.list(kwargsOf(sessionId), limit);
}

export async function updateMemory(sessionId: string, id: string, content: string) {
  const p = await activeProvider();
  if (!p) throw new Error(noProviderMsg());
  return p.update(kwargsOf(sessionId), id, content);
}

export async function deleteMemory(sessionId: string, id: string) {
  const p = await activeProvider();
  if (!p) throw new Error(noProviderMsg());
  return p.delete(kwargsOf(sessionId), id);
}

export async function deleteAllMemories(sessionId: string) {
  const p = await activeProvider();
  if (!p) throw new Error(noProviderMsg());
  return p.deleteAll(kwargsOf(sessionId));
}

export async function getMemory(id: string) {
  const p = await activeProvider();
  if (!p) throw new Error(noProviderMsg());
  return p.get(kwargsOf("main"), id);
}

export async function getMemoryHistory(id: string) {
  const p = await activeProvider();
  if (!p) throw new Error(noProviderMsg());
  return p.history(kwargsOf("main"), id);
}
