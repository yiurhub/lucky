/** Persisted agent registry — the durable backing store behind
 *  `src/agents/registry.ts` (which stays an in-memory Map for the
 *  run-time concerns: status flips, pending approvals, etc.).
 *
 *  One file per agent at `~/.lucky/agents/<name>.json`; mirrors the
 *  `~/.lucky/characters/<id>/persona.json` shape and the atomic
 *  write pattern (`tmp + rename`). Loaded once on boot, then read
 *  exclusively through the registry; persistence only fires on the
 *  user-initiated POST/DELETE paths.
 *
 *  What does NOT belong here: the runtime-only `status` /
 *  `pendingApproval` / `pendingCommand` / `createdAt` / `lastActiveAt`
 *  fields. Those are recomputed by `registerAgent` on load.
 *
 *  `main` is never persisted — it's hard-coded in bootstrap.
 */

import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getLuckyDir } from "@/config/index.js";

export interface AgentDef {
  name: string;
  sessionId: string;
  parentName?: string;
  persona: string;
  model: string;
  description: string;
  /** Conversation type — 'aionrs' (lucky runtime, default) or 'acp'. */
  type?: 'acp' | 'aionrs';
  /** CLI spawn spec for acp agents (command/args/env/cwd). */
  cli?: { command: string; args?: string[]; env?: Record<string, string>; cwd?: string };
  /** Optional group label (AionUi "projects" parity). */
  group?: string;
  /** Custom-agent enable toggle (AionUi setAgentEnabled parity). Default true. */
  enabled?: boolean;
}

const AGENTS_DIR = join(getLuckyDir(), "agents");
let loaded = false;

export async function writeAgent(def: AgentDef): Promise<void> {
  await mkdir(AGENTS_DIR, { recursive: true });
  const target = join(AGENTS_DIR, `${def.name}.json`);
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmp, JSON.stringify(def, null, 2));
  await rename(tmp, target);
}

export async function deleteAgentFile(name: string): Promise<void> {
  const target = join(AGENTS_DIR, `${name}.json`);
  await unlink(target).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
  });
}

/** Read every persisted agent definition. Result shape is the wire shape
 *  that POST /agents accepts (no runtime fields). Cached until
 *  `invalidateAgentStore()` fires (POST/DELETE/Bootstrap miss). The
 *  directory is NOT pre-created here — a fresh install that has never
 *  registered a custom agent should not see `~/.lucky/agents/` appear on
 *  disk. The directory materializes the first time `writeAgent` runs. */
let cache: { mtimeMs: number; entries: AgentDef[] } | null = null;

export async function listAgentDefs(): Promise<AgentDef[]> {
  let dirStat: Awaited<ReturnType<typeof stat>>;
  try { dirStat = await stat(AGENTS_DIR); }
  catch { return cache?.entries ?? []; }
  if (cache && cache.mtimeMs === dirStat.mtimeMs) return cache.entries;
  const out: AgentDef[] = [];
  try {
    const dirs = await readdir(AGENTS_DIR, { withFileTypes: true });
    for (const d of dirs) {
      if (!d.isFile() || !d.name.endsWith(".json")) continue;
      try {
        const raw = await readFile(join(AGENTS_DIR, d.name), "utf-8");
        out.push(JSON.parse(raw) as AgentDef);
      } catch { /* skip corrupted */ }
    }
  } catch { /* no dir yet */ }
  cache = { mtimeMs: dirStat.mtimeMs, entries: out };
  return out;
}

export function invalidateAgentStore(): void { cache = null; loaded = false; }

/** Tracks whether the boot-time loader has run this process, so the
 *  GET /agents route can lazy-load on first hit without re-scanning. */
export function markLoaded(): void { loaded = true; }
export function isLoaded(): boolean { return loaded; }
