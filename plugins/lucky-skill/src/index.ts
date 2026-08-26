/**
 * Lucky-skill plugin — registers lucky's installed-skills root
 * (~/.lucky/workspaces/skills/<name>/SKILL.md) as a `ctx.skills` provider, so
 * the dsh web UI and the preset's `tool-skill` see and load the same skills
 * lucky's QueryEngine lists.
 *
 * The provider is disk-backed: discovery reads each SKILL.md frontmatter on
 * every `list()` (the registry caches per cwd/revision), and `get()` re-reads
 * the file — one data source, no duplicated store. Invocation policy is
 * all-invocable (lucky has no per-surface distinction). Names outside dsh's
 * kebab-case grammar are skipped — they could never be addressed through the
 * registry anyway.
 */

import { watch, type FSWatcher } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import type { Context } from '@deepseek-ai/cordis';
import type {
  SkillCandidate,
  SkillDefinition,
  SkillLookupOptions,
  SkillProvider,
  SkillProviderControl,
} from '@deepseek-ai/dsh-skill';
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

/** dsh skill-name grammar — candidates outside it can never be addressed. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

interface ParsedFrontmatter {
  name?: string;
  description?: string;
  whenToUse?: string;
  body: string;
}

/** Minimal YAML frontmatter reader — scalar `key:` fields only, which is all
 *  hub-installed SKILL.md files carry. A malformed file yields undefined and
 *  is skipped (same tolerance direction as lucky's own lenient parser). */
function parseFrontmatter(raw: string): ParsedFrontmatter | undefined {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return undefined;
  const out: ParsedFrontmatter = { body: (m[2] ?? '').trim() };
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!kv) continue;
    const value = (kv[2] ?? '').trim().replace(/^["']|["']$/g, '');
    if (kv[1] === 'name' && !out.name) out.name = value;
    else if (kv[1] === 'description' && !out.description) out.description = value;
    else if (kv[1] === 'whenToUse' && !out.whenToUse) out.whenToUse = value;
  }
  return out;
}

const ALL_INVOCABLE = { modelInvocable: true, userInvocable: true };

/** Provider over lucky's user skills root. `list()` scans `<root>/<name>/
 *  SKILL.md`; `get()` loads the full body via a previously listed locator. */
class LuckySkillProvider implements SkillProvider {
  readonly name = 'lucky';

  constructor(private readonly invalidate: () => void) {}

  async list(_options: SkillLookupOptions): Promise<SkillCandidate[]> {
    let entries: Array<{ isDirectory(): boolean; name: string }>;
    try {
      entries = await readdir(USER_SKILLS_DIR, { withFileTypes: true });
    } catch {
      return [];
    }
    const candidates: SkillCandidate[] = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || !SKILL_NAME.test(entry.name)) continue;
      const dir = `${USER_SKILLS_DIR}/${entry.name}`;
      const path = `${dir}/SKILL.md`;
      let raw: string;
      try {
        raw = await readFile(path, 'utf8');
      } catch {
        continue;
      }
      const parsed = parseFrontmatter(raw);
      const description = parsed?.description?.trim();
      if (!description) continue;
      candidates.push({
        name: entry.name,
        description,
        ...(parsed?.whenToUse ? { whenToUse: parsed.whenToUse } : {}),
        invocation: ALL_INVOCABLE,
        source: 'custom',
        provider: this.name,
        rank: 300,
        resourceBase: { kind: 'directory', path: dir },
        path,
        locator: path,
      });
    }
    return candidates;
  }

  async get(candidate: SkillCandidate, options: SkillLookupOptions): Promise<SkillDefinition | undefined> {
    const path = candidate.locator as string;
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      return undefined;
    }
    options.signal?.throwIfAborted();
    const parsed = parseFrontmatter(raw);
    if (!parsed) return undefined;
    return {
      name: candidate.name,
      description: parsed.description ?? candidate.description,
      ...(parsed.whenToUse ? { whenToUse: parsed.whenToUse } : {}),
      invocation: ALL_INVOCABLE,
      source: candidate.source,
      provider: this.name,
      resourceBase: candidate.resourceBase,
      path,
      content: parsed.body,
    };
  }
}

/**
 * Plugin apply function — registers the provider on `ctx.skills` and feeds
 * root-directory changes into the registration-scoped invalidation so hub
 * installs/uninstalls land on the next catalog read without a restart.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    let invalidate = (): void => {};
    ctx.skills.registerProvider((control) => {
      invalidate = control.invalidate;
      return new LuckySkillProvider(control.invalidate);
    });
    // Debounced watch: atomic writes fan out multiple fs events per install.
    let timer: ReturnType<typeof setTimeout> | null = null;
    let watcher: FSWatcher | undefined;
    try {
      watcher = watch(USER_SKILLS_DIR, () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          invalidate();
        }, 300);
      });
      watcher.on('error', (e) => log.warn({ err: e.message }, 'skills root watch failed — installs need a restart'));
    } catch (e) {
      log.warn({ err: (e as Error)?.message }, 'skills root watch failed — installs need a restart');
    }
    return () => {
      if (timer) clearTimeout(timer);
      watcher?.close();
    };
  }, 'lucky-skill.apply()');
}
