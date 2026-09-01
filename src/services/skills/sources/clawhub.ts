/** ClawHub adapter .
 *  Search: GET /skills?search={q}&limit={n}.
 *  Fetch:  GET /skills/{slug} → latestVersion → /download?slug=&version= (ZIP).
 *  Falls back to /skills/{slug}/versions/{v} for inline files.
 *  SKILL.md only — no support files. */
import type { SkillSourceAdapter, SkillBundle } from './types.js';
import type { RegistrySource, RegistryHit } from '@/services/registries.js';

const TIMEOUT_MS = 30_000;
const SEARCH_LIMIT = 20;

interface ClawHubSkill {
  slug: string;
  name?: string;
  displayName?: string;
  description?: string;
  summary?: string;
  latestVersion?: string;
  installs?: number;
  stats?: { installs?: number; downloads?: number };
}

interface ClawHubSearchResp {
  skills?: ClawHubSkill[];
  data?: ClawHubSkill[];
  items?: ClawHubSkill[];
}
interface ClawHubVersionResp {
  version?: string;
  files?: Array<{ path: string; content: string }>;
  content?: string;
}

async function httpGet<T>(url: string, retries = 2): Promise<T> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: c.signal });
      if (res.status === 429) {
        const retryAfter = parseInt(res.headers.get('retry-after') ?? '5', 10);
        clearTimeout(t);
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, Math.min(retryAfter * 1000, 30_000)));
          continue;
        }
        throw new Error('rate limited');
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      return (await res.json()) as T;
    } finally {
      clearTimeout(t);
    }
  }
  throw new Error('max retries exceeded');
}

export const clawhubAdapter: SkillSourceAdapter = {
  async search(src, q) {
    const query = q.trim();
    if (query.length < 2) return [];
    try {
      const j = await httpGet<ClawHubSearchResp>(
        `${src.baseUrl}/skills?search=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}`
      );
      const items = j.items ?? j.skills ?? j.data ?? [];
      return items.map((s): RegistryHit => ({
        id: `clawhub/${s.slug}`,
        identifier: `clawhub/${s.slug}`,
        registryId: src.id,
        name: s.displayName ?? s.name ?? s.slug,
        description: s.summary ?? s.description ?? '',
        source: 'clawhub',
        installs: s.stats?.installs ?? s.installs,
        trust: 'community',
      }));
    } catch {
      return [];
    }
  },

  async fetch(id, src) {
    const slug = id.replace(/^clawhub\//, '');
    const detail = await httpGet<ClawHubSkill>(`${src.baseUrl}/skills/${encodeURIComponent(slug)}`);
    const version = detail.latestVersion ?? 'latest';

    // Inline version endpoint (ClawHub returns files inline per version)
    const ver = await httpGet<ClawHubVersionResp>(
      `${src.baseUrl}/skills/${encodeURIComponent(slug)}/versions/${encodeURIComponent(version)}`
    );
    if (ver.files?.length) {
      const md = ver.files.find((f) => f.path === 'SKILL.md')?.content;
      if (md) return { files: [{ path: 'SKILL.md', contents: md }], source: 'clawhub' };
    }
    if (ver.content) return { files: [{ path: 'SKILL.md', contents: ver.content }], source: 'clawhub' };
    throw new Error(`could not resolve SKILL.md for clawhub/${slug}`);
  },
};
