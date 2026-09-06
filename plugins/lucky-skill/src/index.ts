/**
 * Lucky-skill plugin — registers each installed skill under
 * (~/.lucky/skills/<name>/SKILL.md) as its own `ctx.skills`
 * entry, so the dsh web UI and the `tool-skill` catalog/loader see exactly
 * the same per-skill catalog lucky's hub manages — one store, per-skill
 * registry granularity (D3: dynamic registration covers hub-installed
 * skills; a packaged per-skill plugin is a folder that calls the same
 * register path at apply time).
 *
 * Registration is a full re-sync per change: the hub's install/uninstall/
 * toggle flows poke the `luckySkillBridge` service (instant, deterministic)
 * and a filesystem watcher on the skills root catches everything else
 * (hand edits, auto-learned skills, cron-suggested skills). Disabled skills
 * (state file ~/.lucky/skills.json, the same file lucky's own loader reads)
 * register with invocation turned off — invisible to model and user
 * surfaces on both loops, still listed for management. Names outside dsh's
 * kebab-case grammar are skipped — they could never be addressed through
 * the registry anyway.
 */

import { watch, type FSWatcher } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import type { SkillRegistration } from '@deepseek-ai/dsh-skill';
import z from '@deepseek-ai/schemastery';
import { USER_SKILLS_DIR } from 'lucky/dist/services/skills/skill.js';
import logger from 'lucky/dist/utils/logger.js';

const log = logger('lucky-skill-plugin');

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-skill';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['skills'] as const;

/** Plugin configuration schema (no options — the skills root is lucky's own). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** dsh skill-name grammar — entries outside it can never be addressed. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Disabled-state sidecar — sibling of the skills root
 *  (~/.lucky/skills.json); written by the hub service's toggle. */
const SKILL_STATE_FILE = join(USER_SKILLS_DIR, '..', 'skills.json');

const INVOCATION_ALL = { modelInvocable: true, userInvocable: true };
const INVOCATION_DISABLED = { modelInvocable: false, userInvocable: false };

interface ParsedSkill {
  name: string;
  description?: string;
  whenToUse?: string;
  body: string;
}

/** Lenient SKILL.md parse (scalar YAML frontmatter + folded `>|` blocks).
 *  Falls back name → dir name, description → first non-heading markdown
 *  line, mirroring the hub service's lenient loader so the registry covers
 *  every skill the local loader lists. */
function parseSkillFile(raw: string, fallbackName: string): ParsedSkill {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const body = m ? (m[2] ?? '').trim() : raw.trim();
  if (!m) return { name: fallbackName, description: firstMarkdownLine(body), body };
  const fields: Record<string, string> = {};
  let open = '';
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
    if (kv) {
      const key = kv[1];
      if (key in fields) {
        open = ''; // first key wins — later duplicates ignored
        continue;
      }
      let value = (kv[2] ?? '').trim().replace(/^["']|["']$/g, '');
      // Folded/block scalar marker (`desc: >` / `|`) — indented lines
      // below append to this key.
      open = /^[>|][+-]?$/.test(value) ? key : '';
      if (open) value = '';
      fields[key] = value;
    } else if (open && /^\s+\S/.test(line)) {
      fields[open] += ` ${line.trim()}`;
    }
  }
  const name = fields.name?.trim() || fallbackName;
  const description = fields.description?.trim() || firstMarkdownLine(body);
  return { name, description, whenToUse: fields.whenToUse, body };
}

/** First non-empty, non-heading markdown line — the fallback description. */
function firstMarkdownLine(md: string): string {
  const first = md
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  return (first ?? '').slice(0, 120);
}

async function readDisabled(): Promise<Set<string>> {
  try {
    const parsed = JSON.parse(await readFile(SKILL_STATE_FILE, 'utf-8')) as { disabled?: unknown };
    return new Set(
      Array.isArray(parsed.disabled) ? parsed.disabled.filter((n): n is string => typeof n === 'string') : []
    );
  } catch {
    return new Set();
  }
}

/** Bridge service the hub service pokes after programmatic writes — the
 *  deterministic sync path; the filesystem watcher is the safety net. */
class LuckySkillBridge extends Service {
  constructor(
    ctx: Context,
    private readonly schedule: () => void
  ) {
    super(ctx, 'luckySkillBridge');
  }

  refresh(): void {
    this.schedule();
  }
}

/**
 * Plugin apply function — publishes the bridge service, registers every
 * installed skill as its own `ctx.skills` entry, and keeps the catalog in
 * sync through the watcher + bridge refresh.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  const disposers = new Map<string, () => void>();
  let watcher: FSWatcher | undefined;
  let watcherTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let chain: Promise<void> = Promise.resolve();

  const schedule = (): void => {
    chain = chain.then(refresh).catch((e) => {
      if (!closed) log.warn({ err: (e as Error)?.message ?? String(e) }, 'skill sync failed');
    });
  };

  /** Watch the skills root (recursive where the platform supports it —
   *  win32/macOS — so in-place SKILL.md edits land too; dir add/remove
   *  fires everywhere). Attached once the root exists, so a first boot
   *  that installs default skills after this plugin mounts still gets one. */
  const ensureWatcher = (): void => {
    if (watcher || closed) return;
    const onChange = (): void => {
      if (watcherTimer) clearTimeout(watcherTimer);
      watcherTimer = setTimeout(() => {
        watcherTimer = null;
        schedule();
      }, 300);
    };
    try {
      watcher = watch(USER_SKILLS_DIR, { recursive: true }, onChange);
    } catch {
      try {
        watcher = watch(USER_SKILLS_DIR, onChange);
      } catch (e) {
        log.warn(
          { err: (e as Error)?.message ?? String(e) },
          'skills root watch failed — bridge refresh covers programmatic writes'
        );
      }
    }
    watcher?.on('error', (e) => {
      log.warn({ err: e.message }, 'skills root watch failed — bridge refresh covers programmatic writes');
      watcher = undefined;
    });
  };

  /** Full re-sync: dispose every entry, re-scan the root, register one
   *  entry per skill with its current invocation state. */
  const refresh = async (): Promise<void> => {
    if (closed) return;
    for (const dispose of disposers.values()) dispose();
    disposers.clear();
    const disabled = await readDisabled();
    let entries;
    try {
      entries = await readdir(USER_SKILLS_DIR, { withFileTypes: true });
    } catch {
      return; // root absent — nothing installed yet
    }
    ensureWatcher();
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const skillDir = join(USER_SKILLS_DIR, entry.name);
        const raw = await readFile(join(skillDir, 'SKILL.md'), 'utf-8');
        const parsed = parseSkillFile(raw, entry.name);
        if (!SKILL_NAME.test(parsed.name) || !parsed.description) continue;
        const registration: SkillRegistration = {
          name: parsed.name,
          description: parsed.description,
          ...(parsed.whenToUse ? { whenToUse: parsed.whenToUse } : {}),
          source: 'custom',
          provider: 'lucky',
          content: parsed.body,
          path: join(skillDir, 'SKILL.md'),
          resourceBase: { kind: 'directory', path: skillDir },
          invocation: disabled.has(parsed.name) ? INVOCATION_DISABLED : INVOCATION_ALL,
        };
        disposers.set(parsed.name, ctx.skills.register(registration));
      } catch (e) {
        log.warn({ skill: entry.name, err: (e as Error)?.message ?? String(e) }, 'skill registration skipped');
      }
    }
  };

  ctx.effect(() => {
    void new LuckySkillBridge(ctx, schedule);
    schedule();
    return () => {
      closed = true;
      if (watcherTimer) clearTimeout(watcherTimer);
      watcher?.close();
      for (const dispose of disposers.values()) dispose();
      disposers.clear();
    };
  }, 'lucky-skill.apply()');
}
