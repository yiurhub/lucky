/** Memory graph API — raw material for the console's memory-graph panel.
 *  The curated notes + knowledge tables live in @lucky/dsh-memory (read
 *  through the `luckyMemory` ctx service, only reachable after the dsh host
 *  booted); the plugin is offline → an empty 200 payload, never a 503 — the
 *  page renders its empty state. Persona cards are read straight from
 *  ~/.lucky/characters/<id>/persona.json. Every read handler is mtime-cached
 *  off the two storage files + the characters dir and serialised once per
 *  miss. */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Hono } from 'hono';
import { dshHomePath } from '@deepseek-ai/dsh-home-paths';
import { cachedJsonString } from '@/services/bootstrap/cache.js';
import { getLuckyDir } from '@/config/index.js';
import { getDshContext, isDshHostReady } from '@/dsh/host.js';

interface MemoryTarget {
  entries: string[];
  charCount: number;
  charLimit: number;
}

/** Structural shape of the @lucky/dsh-memory ctx service (kept local so the
 *  route layer has no package edge into the plugin). */
interface MemorySvc {
  graph(): {
    memory: MemoryTarget;
    user: MemoryTarget;
    knowledge: {
      facts: Array<{ key: string; content: string }>;
      docs: Array<{ key: string; id: string; name: string; docType: string; content: string }>;
    };
  };
}

const CHARACTERS_DIR = join(getLuckyDir(), 'characters');
const memoryStorageFile = (): string => dshHomePath('storages', 'lucky_memory.json');
const knowledgeStorageFile = (): string => dshHomePath('storages', 'lucky_knowledge.json');

const emptyTarget = (): MemoryTarget => ({ entries: [], charCount: 0, charLimit: 0 });

/** Resolve the memory plugin service, or null when the host/plugin isn't up. */
async function memoryService(): Promise<MemorySvc | null> {
  if (!isDshHostReady()) return null;
  try {
    const ctx = await getDshContext();
    return (ctx.get('luckyMemory') as MemorySvc | undefined) ?? null;
  } catch {
    return null;
  }
}

/** Persona cards for the graph anchors — persona.json parsed so the node
 *  preview shows the real persona (character / traits / backstory), not an
 *  id+name shell. Directories without a readable persona.json are skipped. */
async function listPersonas(): Promise<
  Array<{ id: string; name: string; character?: string; traits?: string[]; backstory?: string }>
> {
  let dirs;
  try {
    dirs = await readdir(CHARACTERS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Array<{ id: string; name: string; character?: string; traits?: string[]; backstory?: string }> = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    try {
      const p = JSON.parse(await readFile(join(CHARACTERS_DIR, d.name, 'persona.json'), 'utf-8')) as {
        name?: unknown;
        character?: unknown;
        traits?: unknown;
        backstory?: unknown;
      };
      out.push({
        id: d.name,
        name: typeof p.name === 'string' ? p.name : d.name,
        ...(typeof p.character === 'string' && p.character ? { character: p.character } : {}),
        ...(Array.isArray(p.traits)
          ? { traits: p.traits.filter((t): t is string => typeof t === 'string' && t !== '') }
          : {}),
        ...(typeof p.backstory === 'string' && p.backstory ? { backstory: p.backstory } : {}),
      });
    } catch {
      /* unreadable persona — skip */
    }
  }
  return out;
}

const app = new Hono();

app.get('/graph', async (c) => {
  const body = await cachedJsonString(
    'memory:graph',
    [memoryStorageFile(), knowledgeStorageFile(), CHARACTERS_DIR],
    async () => {
      const svc = await memoryService();
      let g: ReturnType<MemorySvc['graph']> | null = null;
      try {
        if (svc) g = svc.graph();
      } catch {
        g = null;
      }
      if (!g) {
        return {
          available: false,
          memory: emptyTarget(),
          user: emptyTarget(),
          knowledge: { facts: [], docs: [] },
          personas: [],
        };
      }
      return { available: true, ...g, personas: await listPersonas() };
    }
  );
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

export default app;
