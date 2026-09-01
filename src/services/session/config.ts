/** Session lifecycle: create / read / list / delete / reset / set-model.
 *  Owns the session.json on-disk shape; stat reads go through cache.ts.
 *  Best-effort throughout — agent checkpoints / file-history may be cold. */
import { join, resolve } from 'path';
import { homedir } from 'os';
import { existsSync } from 'fs';
import { readFile, readdir, writeFile, rm, mkdir, access } from 'fs/promises';
import { getLuckyDir } from '@/config/index.js';
import { invalidate } from '@/services/bootstrap/cache.js';
import type { SessionConfig } from './types.js';
import { SessionConfigSchema } from './types.js';

export const SESSIONS_DIR = join(getLuckyDir(), 'sessions');
export const sessionDir = (id: string) => join(SESSIONS_DIR, id);
export const configFile = (id: string) => join(sessionDir(id), 'session.json');

async function ensureDir() {
  if (!existsSync(SESSIONS_DIR)) await mkdir(SESSIONS_DIR, { recursive: true });
}

/** Idempotent: a re-create returns the existing config without clobbering createdAt. */
export async function createSession(
  sessionId: string,
  persona?: string,
  model?: string,
  cwd?: string
): Promise<SessionConfig> {
  const existing = await getSession(sessionId);
  if (existing) {
    invalidateCacheFor(existing.config.id);
    return existing.config;
  }
  await ensureDir();
  const sid = sessionId || crypto.randomUUID();
  const now = Date.now();
  await mkdir(sessionDir(sid), { recursive: true });
  const resolvedCwd = cwd ? await resolveSessionCwd(cwd) : undefined;
  const config = SessionConfigSchema.parse({
    id: sid,
    persona: persona || 'lucky',
    // Empty = follow the global default (config.defaults.model.primary) via
    // resolveModelId. Only pin a concrete model when the caller explicitly
    // chose one, so switching the default in Providers takes effect at once.
    model: model || '',
    // Hermes `session_cwd` / CC `cwd` parity: an explicitly provided (and
    // existing) working directory is pinned on the session. Omitted → the
    // field stays absent and tools fall back to process.cwd().
    ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
    createdAt: now,
    updatedAt: now,
  });
  await writeFile(configFile(sid), JSON.stringify(config, null, 2));
  return config;
}

/** Pin a session's working directory (Hermes `_set_session_cwd` parity).
 *  Resolves `~`, validates the directory exists, persists + invalidates the
 *  cached snapshot. Returns false for an unknown session or a non-existent
 *  directory — the caller surfaces the reason, never mutates silently. */
export async function setSessionCwd(sessionId: string, cwd: string): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  const resolved = await resolveSessionCwd(cwd);
  if (!resolved) return false;
  s.config.cwd = resolved;
  s.config.updatedAt = Date.now();
  await writeFile(configFile(sessionId), JSON.stringify(s.config, null, 2));
  invalidateCacheFor(sessionId);
  return true;
}

/** Read the session's pinned working directory, or undefined when the session
 *  has none (tools then fall back to process.cwd()). */
export async function getSessionCwd(sessionId: string): Promise<string | undefined> {
  const s = await getSession(sessionId);
  return s?.config.cwd;
}

/** Unpin a session's working directory (the Explorer "clear workspace" path).
 *  Removes the cwd field from session.json so tools fall back to process.cwd(). */
export async function clearSessionCwd(sessionId: string): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  delete s.config.cwd;
  s.config.updatedAt = Date.now();
  await writeFile(configFile(sessionId), JSON.stringify(s.config, null, 2));
  invalidateCacheFor(sessionId);
  return true;
}

/** Resolve a user-supplied cwd to an absolute, existing directory — `~`
 *  expanded, invalid/missing dirs rejected. Returns undefined when unusable. */
async function resolveSessionCwd(input: string): Promise<string | undefined> {
  const expanded = input.startsWith('~') ? join(homedir(), input.slice(1)) : input;
  const abs = resolve(expanded);
  try {
    await access(abs);
    return abs;
  } catch {
    return undefined;
  }
}

/** Set the session's display title. null clears the title so the derived
 *  firstPrompt shows again. Persists to session.json + invalidates the
 *  cached snapshot; returns false for an unknown session. The dsh twin's
 *  log-backed title follows via ctx.sessionTitle.rename (contained). */
export async function setSessionTitle(sessionId: string, title: string | null): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  if (title === null || title === '') delete s.config.title;
  else s.config.title = title;
  s.config.updatedAt = Date.now();
  await writeFile(configFile(sessionId), JSON.stringify(s.config, null, 2));
  invalidateCacheFor(sessionId);
  try {
    const { getDshSession } = await import('@/dsh/loop.js');
    const { getDshContext } = await import('@/dsh/host.js');
    const session = getDshSession(sessionId);
    if (session && title) {
      const ctx = await getDshContext();
      ctx.get('sessionTitle')?.rename(session as never, title);
    }
  } catch {
    /* dsh host down — lucky-side title is authoritative anyway */
  }
  return true;
}

/** Set the per-session model. Writes session.json + invalidates the cached
 *  stats snapshot so the next computeSessionStats() reads the new model.
 *  Returns false if the session id is unknown. The new model takes effect
 *  on the NEXT invoke (the in-flight LLM call, if any, finishes with the
 *  old model). */
export async function setSessionModel(sessionId: string, modelId: string): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  s.config.model = modelId;
  s.config.updatedAt = Date.now();
  await writeFile(configFile(sessionId), JSON.stringify(s.config, null, 2));
  invalidateCacheFor(sessionId);
  return true;
}

/** Set the per-session reasoning effort. Writes session.json + invalidates the
 *  cached stats snapshot so the next computeSessionStats() reads the new level.
 *  "auto" clears the override so the default (max) applies. Takes effect on the
 *  NEXT invoke (the in-flight LLM call, if any, finishes with the old effort). */
export async function setSessionEffort(sessionId: string, effort: string): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  s.config.effort = effort;
  s.config.updatedAt = Date.now();
  await writeFile(configFile(sessionId), JSON.stringify(s.config, null, 2));
  invalidateCacheFor(sessionId);
  return true;
}

/** Merge a partial update into session.json (read-modify-write). Best-effort;
 *  returns false if the session id is unknown. Drives the turn in-flight /
 *  resume-pending markers used by restart hot-recovery. */
export async function patchSession(sessionId: string, patch: Partial<SessionConfig>): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  const next: SessionConfig = { ...s.config, ...patch, updatedAt: Date.now() };
  await writeFile(configFile(sessionId), JSON.stringify(next, null, 2));
  invalidateCacheFor(sessionId);
  return true;
}

/** Mark a turn as in-flight (called at turn start; cleared on clean finalize).
 *  A marker left behind at hydrate time means the previous turn was killed or
 *  crashed mid-flight. */
export async function markTurnInFlight(sessionId: string, reason?: string): Promise<boolean> {
  return patchSession(sessionId, {
    inFlightTurn: { startedAt: Date.now(), ...(reason ? { reason } : {}) },
    resumePending: undefined,
  });
}

/** Mark a turn interrupted in-process (aborted). Sets `resumePending` so the
 *  next hydrate injects the recovery note. */
export async function markTurnInterrupted(sessionId: string, reason?: string): Promise<boolean> {
  return patchSession(sessionId, {
    resumePending: { since: Date.now(), ...(reason ? { reason } : {}) },
    inFlightTurn: undefined,
  });
}

/** Clear both turn markers (clean finalize, or after hydrate has consumed them). */
export async function clearTurnMarkers(sessionId: string): Promise<boolean> {
  return patchSession(sessionId, { inFlightTurn: undefined, resumePending: undefined });
}

export async function getSession(id: string): Promise<{ config: SessionConfig } | null> {
  try {
    const raw = await readFile(configFile(id), 'utf-8');
    return { config: SessionConfigSchema.parse(JSON.parse(raw)) };
  } catch {
    return null;
  }
}

export async function listSessions(): Promise<SessionConfig[]> {
  try {
    const entries = await readdir(SESSIONS_DIR, { withFileTypes: true });
    const dirs = entries.filter((d) => d.isDirectory());
    const rows = await Promise.all(
      dirs.map(async (d) => {
        try {
          const raw = await readFile(configFile(d.name), 'utf-8');
          return SessionConfigSchema.parse(JSON.parse(raw));
        } catch {
          return null;
        }
      })
    );
    return rows.filter((r): r is SessionConfig => r !== null);
  } catch {
    return [];
  }
}

export async function getOrCreateSession(id: string): Promise<SessionConfig> {
  return (await getSession(id))?.config || (await createSession(id));
}

export async function deleteSession(id: string): Promise<boolean> {
  try {
    // dsh-native delete parity FIRST: the web sidebar's remove IS a workspace
    // archive — hide the twin from every dsh surface (durable in the
    // registry's storage) before tearing the live twin down. Without this a
    // deleted lucky session resurrects in the dsh sidebar on the next boot.
    try {
      const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
      if (isDshHostReady()) {
        const ctx = (await getDshContext()) as { workspaceRegistry?: { archiveSession(sid: string): Promise<void> } };
        await ctx.workspaceRegistry?.archiveSession(id);
      }
    } catch {
      /* host down or session unknown to the registry — teardown below still runs */
    }
    // Drop the dsh twin (agent registry + live session entry) so the
    // dsh UI stops listing a session whose lucky store is about to vanish.
    try {
      const { disposeDshTwin } = await import('@/dsh/loop.js');
      disposeDshTwin(id);
    } catch {
      /* dsh host down — nothing to tear down */
    }
    // Close SqliteSaver's handle first — on Windows an open SQLite file
    // locks the dir and rm returns EBUSY even with force:true.
    try {
      const { getCheckpointer } = await import('@/agents/checkpoint/index.js');
      await getCheckpointer().deleteThread(id);
    } catch {
      /* agent cold — fine */
    }
    // Drop the cache BEFORE rm: deleteThread already wiped the checkpoint
    // rows, so if rm then fails (locked file on Windows) a stale cached
    // transcript must not mask the now-empty store.
    invalidateCacheFor(id);
    await rm(sessionDir(id), { recursive: true, force: true });
    try {
      const { removeSessionFileHistory } = await import('@/services/filesystem/filesystem.js');
      await removeSessionFileHistory(id);
    } catch {
      /* file-history may not exist for this session */
    }
    try {
    } catch {}
    return true;
  } catch {
    return false;
  }
}

/** Wipe a session's checkpoint history + file-history snapshots; session.json
 *  is kept so the row reappears. The shared history.jsonl is intentionally left
 *  intact (audit log, not conversation state). Used by /clear and by agent
 *  delete for sessions that can't be rm'd (shared / active / main). */
export async function resetSession(id: string): Promise<boolean> {
  const session = await getSession(id);
  if (!session) return false;
  try {
    const { getCheckpointer } = await import('@/agents/checkpoint/index.js');
    await getCheckpointer().deleteThread(id);
  } catch {
    /* agent cold — checkpoint may not exist yet, that's fine */
  }
  invalidateCacheFor(id);
  try {
    const { removeSessionFileHistory } = await import('@/services/filesystem/filesystem.js');
    await removeSessionFileHistory(id);
  } catch {
    /* file-history may not exist for this session */
  }
  return true;
}

/** Drop every per-session cache key so the next reader hits disk and re-reads
 *  the now-empty checkpoint store (called by delete/reset/removeMessage). */
export function invalidateCacheFor(id: string): void {
  invalidate(`full:${id}`);
  invalidate(`hist:${id}`);
  invalidate(`stats:${id}:h`);
  invalidate(`stats:${id}:n`);
  invalidate(`archive:${id}:i`);
  invalidate(`archive:${id}:n`);
}
