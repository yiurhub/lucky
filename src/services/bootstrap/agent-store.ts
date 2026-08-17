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
import { getSession, patchSession } from "@/services/session/config.js";
import type { SessionConfig } from "@/services/session/types.js";

export interface AgentDef {
  name: string;
  sessionId: string;
  parentName?: string;
  description: string;
  /** Custom-agent enable toggle (AionUi Assistant.enabled parity). Default true. */
  enabled?: boolean;
  // Legacy: conversation-side fields were persisted here before the session.json
  // move. Read-only — hydrateAgentFromDef migrates them into session.json once,
  // then never reads them again (writeAgent never emits them).
  model?: string;
  /** Conversation type — 'aionrs' (lucky runtime, default) or 'acp'. */
  type?: 'acp' | 'aionrs';
  /** CLI spawn spec for acp conversations (command/args/env/cwd). */
  cli?: { command: string; args?: string[]; env?: Record<string, string>; cwd?: string };
  /** Project/group label (AionUi project_id parity). */
  group?: string;
  customTitle?: string;
  pinned?: boolean;
  pinOrder?: number;
  sortOrder?: number;
}
// Conversation-side fields do NOT live here anymore — session.json is the
// conversation entity (AionUi TChatConversation), so type / cli / group /
// model / title / pinned / pinOrder / sortOrder / cwd are read+written through
// src/services/session/. Only agent identity (name / sessionId binding /
// parentName / description / enabled) persists in the def file.

const AGENTS_DIR = join(getLuckyDir(), "agents");
let loaded = false;

/** Hydrate a persisted def into registry-ready fields. Conversation-side
 *  fields hydrate from the SESSION file; legacy values on pre-move def files
 *  migrate into session.json once (never overwriting a session value, and
 *  only when the session exists). When the session is missing, legacy def
 *  values are used as a fallback so the agent still registers. */
export async function hydrateAgentFromDef(def: AgentDef): Promise<{
  name: string;
  sessionId: string;
  parentName?: string;
  description: string;
  type?: 'acp' | 'aionrs';
  cli?: AgentDef["cli"];
  group?: string;
  enabled?: boolean;
  customTitle?: string;
  pinned?: boolean;
  pinOrder?: number;
  sortOrder?: number;
}> {
  const cfg = (await getSession(def.sessionId).catch(() => null))?.config;
  // Session missing (deleted dir, orphaned def) — fall back to the def's own
  // values so the agent still registers; there is nothing to migrate into.
  if (!cfg) {
    return {
      name: def.name,
      sessionId: def.sessionId,
      parentName: def.parentName,
      description: def.description,
      type: def.type,
      cli: def.cli,
      group: def.group,
      enabled: def.enabled,
      customTitle: def.customTitle,
      pinned: def.pinned,
      pinOrder: def.pinOrder,
      sortOrder: def.sortOrder,
    };
  }
  const migrate: Partial<SessionConfig> = {};
  if (def.customTitle && cfg.title === undefined) migrate.title = def.customTitle;
  if (def.pinned !== undefined && cfg.pinned === undefined) migrate.pinned = def.pinned;
  if (def.pinOrder !== undefined && cfg.pinOrder === undefined) migrate.pinOrder = def.pinOrder;
  if (def.sortOrder !== undefined && cfg.sortOrder === undefined) migrate.sortOrder = def.sortOrder;
  if (def.type !== undefined && cfg.type === undefined) migrate.type = def.type;
  if (def.cli !== undefined && cfg.cli === undefined) migrate.cli = def.cli;
  if (def.group !== undefined && cfg.group === undefined) migrate.group = def.group;
  if (def.model && !cfg.model) migrate.model = def.model;
  if (Object.keys(migrate).length > 0) {
    // Best-effort — a failed write just re-migrates on the next load.
    await patchSession(def.sessionId, migrate).catch(() => {});
  }
  const s = { ...cfg, ...migrate };
  return {
    name: def.name,
    sessionId: def.sessionId,
    parentName: def.parentName,
    description: def.description,
    type: s.type,
    cli: s.cli,
    group: s.group,
    enabled: def.enabled,
    customTitle: s.title,
    pinned: s.pinned,
    pinOrder: s.pinOrder,
    sortOrder: s.sortOrder,
  };
}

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
