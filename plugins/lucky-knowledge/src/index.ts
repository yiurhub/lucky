/**
 * Lucky-knowledge plugin — owns the knowledge base on the dsh side.
 * Content lives in the `lucky_knowledge` storage domain (dsh storage
 * backend); the prompt section renders each charId's facts (the only doc
 * injected into the system prompt) plus a listing of the other docs.
 *
 * Legacy ~/.lucky/knowledge/<charId>/ files are imported once per charId
 * on first open (facts.json + catalog docs). The legacy dir is seeded by
 * the boot knowledge phase and stays as a read-only reference — the
 * import retries every refresh tick until a source appears, so boot-order
 * races converge.
 */

import type { Context } from '@deepseek-ai/cordis';
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain';
import type {} from '@deepseek-ai/dsh-system-prompt';
import { readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import z from '@deepseek-ai/schemastery';
import { z as zz } from 'zod/v4';

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-knowledge';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['systemPrompt', 'storageDomain'] as const;

/** Plugin configuration schema (no options — the domain is self-owned). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

// ── Durable layout ─────────────────────────────────────────────
const factSchema = zz.object({ content: zz.string() });
const docSchema = zz.object({ id: zz.string(), name: zz.string(), docType: zz.string(), content: zz.string() });
export const knowledgeDomainSpec = defineDomain({
  name: 'lucky_knowledge',
  version: 1,
  // ponytail: valueSchemas are metadata only (validation lives at the
  // durable read boundary); casts bridge the zod 4.x shape delta.
  tables: {
    facts: domainTable<string, zz.infer<typeof factSchema>>(factSchema as never),
    docs: domainTable<string, zz.infer<typeof docSchema>>(docSchema as never),
  },
});

// ── Default seed (legacy default-knowledge parity — data, not logic) ──
const DEFAULT_FACTS: Record<string, string> = {
  workspace:
    'Workspace at ~/.lucky/. Model providers live in the dsh settings (managed via /api/v1/providers and the dsh Models page). Session schedules and jobs are dsh-native (schedule_* / job_* tools). Config at ~/.lucky/config.json.',
  docs: 'Knowledge docs: worldview.md (persona worldview), dialogues.jsonl (example dialogues), facts.json (core knowledge).',
  memory:
    'Local semantic memory. Native notes at ~/.lucky/memory/ (MEMORY.md / USER.md); semantic recall via the dsh memory domain. Tools: memory_add (store), memory_search (semantic recall, topK default 5). Auto-injected into prompts as <memory_context>.',
  skills:
    "Reusable agent behaviors. User-installed skills live at ~/.lucky/skills/<name>/SKILL.md; plugin-contributed skills live in each plugin's own directory. Both merge into the same metadata-only <available_skills> index (name + description + location, ~50-100 tokens per skill). Format: YAML frontmatter + markdown body; full bodies are NOT pre-loaded. To follow a skill's workflow, call the `skill` tool with its name - it returns the SKILL.md markdown body as the tool result. Marketplace: skills.sh (https://skills.sh).",
};

const DEFAULT_CHAR = 'lucky';
const legacyRoot = () => join(homedir(), '.lucky', 'knowledge');
const REFRESH_MS = 60_000;

/** Cached prompt text (provider must be synchronous). */
let knowledgeText = '';
/** Domain handle once open. */
let domainOpen: Promise<Domain<typeof knowledgeDomainSpec> | undefined> = Promise.resolve(undefined);

interface LegacyDoc {
  id: string;
  name: string;
  filePath: string;
  docType: string;
}

/** Import one charId's legacy dir (catalog.json + doc files) into the
 *  domain when its facts row is missing. Returns true when a source was
 *  found or defaults were seeded — the caller then stops retrying. */
async function ensureSeeded(): Promise<void> {
  const domain = await domainOpen;
  if (!domain) return;
  const facts = domain.table('facts');
  const docs = domain.table('docs');
  if (facts.get(DEFAULT_CHAR)) return;
  const root = legacyRoot();
  let found = false;
  try {
    const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const d of dirs.filter((e) => e.isDirectory())) {
      const charId = d.name;
      let catalog: LegacyDoc[] = [];
      try {
        catalog = JSON.parse(await readFile(join(root, charId, 'catalog.json'), 'utf-8')) as LegacyDoc[];
      } catch {
        catalog = [];
      }
      const factDoc = catalog.find((doc) => doc.filePath.endsWith('facts.json'));
      let factText = '';
      if (factDoc) {
        try {
          factText = await readFile(join(root, factDoc.filePath), 'utf-8');
        } catch {
          factText = '';
        }
      }
      if (!factText) {
        try {
          factText = await readFile(join(root, charId, 'facts.json'), 'utf-8');
        } catch {
          factText = '';
        }
      }
      if (factText) {
        await facts.put(charId, { content: factText });
        found = true;
      }
      for (const doc of catalog) {
        const key = `${charId}/${doc.name}`;
        if (docs.get(key)) continue;
        try {
          const content = await readFile(join(root, doc.filePath), 'utf-8');
          await docs.put(key, { id: doc.id, name: doc.name, docType: doc.docType, content });
        } catch {
          /* unreadable doc — skip */
        }
      }
    }
  } catch {
    /* legacy scan best-effort */
  }
  if (!found && !facts.get(DEFAULT_CHAR)) {
    // No legacy source anywhere — seed the starter facts so a fresh
    // install still gets a knowledge block (default-knowledge parity).
    // Files stay owned by the legacy seeding phase; the domain is the
    // dsh-side source.
    await facts.put(DEFAULT_CHAR, { content: JSON.stringify(DEFAULT_FACTS, null, 2) });
  }
}

/** Render the knowledge block for the system prompt (facts + doc names). */
function renderKnowledge(): string {
  return knowledgeText;
}

/**
 * Plugin apply function — opens the domain, seeds/imports once, and
 * registers the `lucky:knowledge` context section backed by a refreshed
 * cache.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    let disposed = false;
    domainOpen = (async () => {
      try {
        const domain = await ctx.storageDomain.open(knowledgeDomainSpec);
        return disposed ? (domain.close(), undefined) : domain;
      } catch (e) {
        ctx.logger.warn(`lucky-knowledge: domain open failed: ${String(e)}`);
        return undefined;
      }
    })();

    const refresh = async (): Promise<void> => {
      const domain = await domainOpen;
      if (!domain) return;
      try {
        await ensureSeeded();
      } catch {
        /* retried next tick */
      }
      const facts = domain.table('facts').get(DEFAULT_CHAR);
      const docs = [...domain.table('docs').entries()]
        .filter(([k]) => k.startsWith(`${DEFAULT_CHAR}/`))
        .map(([, v]) => v.name);
      if (!facts && !docs.length) {
        knowledgeText = '';
        return;
      }
      const hint = docs.length
        ? `\nAvailable knowledge docs (use read tool: ~/.lucky/knowledge/${DEFAULT_CHAR}/<name>): ${docs.join(', ')}`
        : '';
      knowledgeText = `<knowledge>\n${facts?.content ?? ''}${hint}\n</knowledge>`;
    };
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    const dispose = ctx.systemPrompt.context({
      name: 'lucky:knowledge',
      order: 118,
      text: renderKnowledge,
    });
    return () => {
      disposed = true;
      clearInterval(timer);
      dispose();
      void domainOpen.then((d) => d?.close());
    };
  }, 'lucky-knowledge.apply()');
}
