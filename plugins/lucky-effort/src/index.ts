/**
 * Lucky-effort plugin — owns the session reasoning-effort choice on the
 * dsh side. The stored level lives in the `lucky_effort` storage domain
 * (keyed by session id), replacing the legacy lucky session store; the
 * per-request application stays on the `agent/request` waterfall
 * (dsh-agent), which replaces the frozen `LlmCallConfig` per model call.
 *
 * Resolution chain mirrors the old one: env `CLAUDE_CODE_EFFORT_LEVEL` →
 * stored session level. It only engages when the choice is EXPLICIT — a
 * foreign dsh agent with no stored level keeps the model's own default
 * effort. The candidate id is validated through `ctx.llm.prepareCall`
 * (standalone query, never a dispatch): an unsupported id falls back to
 * `max→high` clamping and then to the dsh default, because
 * `resolveCallFor` throws `UNSUPPORTED_REASONING_EFFORT` on unknown ids.
 */

import type { Context } from '@deepseek-ai/cordis';
import { Service } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-agent';
import type { LlmCallConfig } from '@deepseek-ai/dsh-llm';
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import z from '@deepseek-ai/schemastery';
import { z as zz } from 'zod/v4';

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-effort';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['llm', 'storageDomain'] as const;

/** Plugin configuration schema (no options — the domain is self-owned). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** Reasoning effort levels (CC vocabulary — mirrors the old effort module). */
export type EffortLevel = 'low' | 'medium' | 'high' | 'max';
const LEVELS = ['low', 'medium', 'high', 'max'] as const;
const EFFORT_ENV = 'CLAUDE_CODE_EFFORT_LEVEL';

// ── Durable layout ─────────────────────────────────────────────
const levelSchema = zz.object({ level: zz.enum(['low', 'medium', 'high', 'max']) });
export const effortDomainSpec = defineDomain({
  name: 'lucky_effort',
  version: 1,
  tables: { sessions: domainTable<string, zz.infer<typeof levelSchema>>(levelSchema as never) },
});

/** Candidate ids per level, most-preferred first — `max` clamps down to
 *  `high` when the model has no `max` id (lucky's OpenAI mapping clamp). */
const CANDIDATES: Record<EffortLevel, string[]> = {
  low: ['low'],
  medium: ['medium'],
  high: ['high'],
  max: ['max', 'high'],
};

let domainOpen: Promise<Domain<typeof effortDomainSpec> | undefined> = Promise.resolve(undefined);
/** Per-session resolve memo: level | 'auto' | undefined(no choice yet).
 *  Invalidated on writes; lazily read from the legacy session store once. */
const memo = new Map<string, EffortLevel | 'auto' | undefined>();

/** Env override (CC parity): a valid level wins over everything; 'auto' or
 *  an unset var suppresses; an invalid value keeps the dsh default. */
function envOverride(): EffortLevel | null | undefined {
  const raw = process.env[EFFORT_ENV];
  if (raw === undefined) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'auto') return null;
  return LEVELS.includes(v as EffortLevel) ? (v as EffortLevel) : undefined;
}

/** Read the legacy per-session choice (~/.lucky/sessions/<sid>/session.json
 *  config.effort) once — the file survives until the session migration
 *  removes the legacy layout, after which reads simply miss. */
async function legacyEffort(sid: string): Promise<EffortLevel | 'auto' | undefined> {
  try {
    const raw = JSON.parse(await readFile(join(homedir(), '.lucky', 'sessions', sid, 'session.json'), 'utf-8')) as {
      config?: { effort?: unknown };
    };
    const stored = raw.config?.effort;
    if (stored === 'auto') return 'auto';
    return LEVELS.includes(stored as EffortLevel) ? (stored as EffortLevel) : undefined;
  } catch {
    return undefined;
  }
}

async function resolveLevel(sid: string): Promise<EffortLevel | undefined> {
  // Env wins over every stored source (CC parity); 'auto'/'unset' → stored.
  const env = envOverride();
  if (env === null) return undefined;
  if (env !== undefined) return env;
  if (!memo.has(sid)) {
    const legacy = await legacyEffort(sid);
    memo.set(sid, legacy);
    if (legacy !== undefined && legacy !== 'auto') {
      // Fold a legacy read into the domain (best-effort) so it becomes the
      // dsh-side source of truth on the next request.
      const domain = await domainOpen;
      await domain?.table('sessions').put(sid, { level: legacy }).catch(() => undefined);
    }
  }
  const m = memo.get(sid);
  return m === undefined || m === 'auto' ? undefined : m;
}

/** First candidate id the model accepts, validated via a standalone
 *  prepareCall (no dispatch). `undefined` = keep the dsh default. */
async function supportedEffort(ctx: Context, config: LlmCallConfig, level: EffortLevel): Promise<string | undefined> {
  for (const id of CANDIDATES[level]) {
    try {
      const prepared = await ctx.llm.prepareCall({ ...config, reasoningEffort: ReasoningEffortId(id) });
      return prepared.config.reasoningEffort === undefined ? id : prepared.config.reasoningEffort;
    } catch (e: any) {
      if (/UNSUPPORTED_REASONING_EFFORT/.test(String(e?.code ?? e?.message))) continue;
      ctx.logger.warn(`effort validation failed for ${id} — keeping dsh default: ${e?.message}`);
      return undefined;
    }
  }
  return undefined;
}

/** Effort service on ctx — the write path for API/UI setters. */
class LuckyEffortService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'luckyEffort');
  }

  /** Current explicit level for a session ('auto' = follow model default). */
  async get(sid: string): Promise<EffortLevel | 'auto' | undefined> {
    const env = envOverride();
    if (env === null) return 'auto'; // env suppress → 'auto'
    if (env !== undefined) return env;
    const domain = await domainOpen;
    const row = domain?.table('sessions').get(sid);
    if (row) return row.level;
    return memo.get(sid);
  }

  /** Persist the session's effort choice ('auto' clears the stored level). */
  async set(sid: string, level: EffortLevel | 'auto'): Promise<void> {
    const domain = await domainOpen;
    if (level === 'auto') {
      await domain?.table('sessions').delete(sid).catch(() => undefined);
    } else {
      await domain?.table('sessions').put(sid, { level }).catch(() => undefined);
    }
    memo.set(sid, level);
  }
}

/**
 * Plugin apply function — opens the domain, publishes the effort service,
 * and replaces the call config on the agent/request waterfall.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    let disposed = false;
    domainOpen = (async () => {
      try {
        const domain = await ctx.storageDomain.open(effortDomainSpec);
        // Warm the memo from the domain for live sessions.
        for (const [sid, row] of domain.table('sessions').entries()) {
          if (!memo.has(sid)) memo.set(sid, row.level);
        }
        return disposed ? (domain.close(), undefined) : domain;
      } catch (e) {
        ctx.logger.warn(`lucky-effort: domain open failed: ${String(e)}`);
        return undefined;
      }
    })();
    new LuckyEffortService(ctx);
    return ctx.on('agent/request', async (payload, next) => {
      const config = await next();
      const level = await resolveLevel(String(payload.agent.id));
      if (!level) return config;
      const effort = await supportedEffort(ctx, config, level);
      return effort === undefined ? config : { ...config, reasoningEffort: ReasoningEffortId(effort) };
    });
  }, 'lucky-effort.apply()');
}
