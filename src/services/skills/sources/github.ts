/** GitHub skill taps adapter -- multi-vendor GitHub skill taps adapter
 *  .
 *
 *  Enumerates skill directories across `DEFAULT_TAPS` via the GitHub Contents
 *  API, fetches SKILL.md per directory (inspect), and does in-memory substring
 *  matching for search.  `fetch` retrieves SKILL.md + any referenced support
 *  files validated against the Git Trees API (reject non-blob / symlink).
 *
 *  Trust: repos in `TRUSTED_REPOS` → "trusted"; all others → "community".
 *  Identifier format: `owner/repo/<path>/dir`. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SkillSourceAdapter, SkillBundle } from './types.js';
import { referencedSupportPaths } from './support-files.js';
import { getLuckyDir } from '@/config/index.js';
import type { RegistrySource, RegistryHit } from '@/services/registries.js';
import logger from '@/utils/logger.js';

const log = logger('github-adapter');

// ── Constants  ────────────────────────────────

/** Each tap is a {repo, path} tuple — `path` is the in-repo directory,
 *  empty string means repo root. */
const DEFAULT_TAPS: Array<{ repo: string; path: string }> = [
  { repo: 'openai/skills', path: 'skills/.curated' },
  { repo: 'openai/skills', path: 'skills/.system' },
  { repo: 'anthropics/skills', path: 'skills' },
  { repo: 'huggingface/skills', path: 'skills' },
  { repo: 'NVIDIA/skills', path: 'skills' },
  { repo: 'garrytan/gstack', path: '' },
];

/** Repos whose skills get "trusted" trust (skills_guard.py:44). */
const TRUSTED_REPOS = new Set(['openai/skills', 'anthropics/skills', 'huggingface/skills', 'NVIDIA/skills']);

/** Per-tap provider label (skills_hub.py:503). */
const GITHUB_TAP_PROVIDERS: Record<string, string> = {
  'openai/skills': 'OpenAI',
  'anthropics/skills': 'Anthropic',
  'huggingface/skills': 'HuggingFace',
  'NVIDIA/skills': 'NVIDIA',
  'voltagent/awesome-agent-skills': 'VoltAgent',
  'garrytan/gstack': 'gstack',
  'minimax-ai/cli': 'MiniMax',
};

const TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;
const INDEX_CACHE_TTL_MS = 3600_000; // 1 h

// ── Cache ───────────────────────────────────────────────────────────

const CACHE_DIR = join(getLuckyDir(), 'cache', 'github-taps');

interface CacheEntry {
  ts: number;
  skills: Array<{ identifier: string; name: string; description: string; tags: string[]; provider: string }>;
}

function cacheKey(repo: string, path: string): string {
  return `${repo.replace(/\//g, '_')}_${path.replace(/\//g, '_') || 'root'}`;
}

async function readCache(repo: string, path: string): Promise<CacheEntry | null> {
  try {
    const raw = JSON.parse(await readFile(join(CACHE_DIR, `${cacheKey(repo, path)}.json`), 'utf-8')) as CacheEntry;
    if (Date.now() - raw.ts < INDEX_CACHE_TTL_MS) return raw;
  } catch {
    /* miss */
  }
  return null;
}

async function writeCache(repo: string, path: string, skills: CacheEntry['skills']): Promise<void> {
  try {
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(join(CACHE_DIR, `${cacheKey(repo, path)}.json`), JSON.stringify({ ts: Date.now(), skills }));
  } catch {
    /* best effort */
  }
}

// ── GitHub HTTP wrapper ─────────────────────────────────────────────
// Honors X-RateLimit-Reset / Retry-After + 5xx backoff (skills_hub.py:851).

async function githubGetRaw(repo: string, path: string): Promise<{ ok: boolean; body: string; status: number }> {
  const url = `https://api.github.com/repos/${repo}/contents/${path}`;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: c.signal,
        headers: { Accept: 'application/vnd.github.v3.raw' },
      });
      clearTimeout(t);
      if (res.status === 403 || res.status === 429) {
        // Rate limited — respect Retry-After or X-RateLimit-Reset
        const retryAfter = res.headers.get('retry-after');
        const rateLimitReset = res.headers.get('x-ratelimit-reset');
        const waitMs = retryAfter
          ? parseInt(retryAfter, 10) * 1000
          : rateLimitReset
            ? Math.max(0, parseInt(rateLimitReset, 10) * 1000 - Date.now())
            : 5000;
        if (attempt < MAX_RETRIES) {
          await new Promise((r) => setTimeout(r, Math.min(waitMs, 30_000)));
          continue;
        }
      }
      if (res.status >= 500 && attempt < MAX_RETRIES) {
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 30_000)));
        continue;
      }
      return { ok: res.ok, body: await res.text(), status: res.status };
    } catch (e: any) {
      clearTimeout(t);
      if (attempt < MAX_RETRIES) {
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 30_000)));
        continue;
      }
      return { ok: false, body: String(e?.message ?? e), status: 0 };
    }
  }
  return { ok: false, body: 'max retries', status: 0 };
}

async function githubGetJson<T>(repo: string, path: string): Promise<T | null> {
  const r = await githubGetRaw(repo, path);
  if (!r.ok) return null;
  try {
    return JSON.parse(r.body) as T;
  } catch {
    return null;
  }
}

// ── Types ───────────────────────────────────────────────────────────

interface GitHubContentsEntry {
  name: string;
  type: string; // "dir" | "file" | ...
  path: string;
}

interface GitHubTreeEntry {
  path?: string;
  type?: string; // "blob" | "tree"
  mode?: string; // "100644", "120000" (symlink), etc.
}

interface GitHubTreeData {
  sha?: string;
  tree?: GitHubTreeEntry[];
  truncated?: boolean;
}

// ── Inspect (fetch + parse SKILL.md frontmatter) ────────────────────

function parseFrontmatterQuick(md: string): { name: string; description: string; tags: string[] } | null {
  const m = md.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  const yaml = m[1];
  const name = yaml.match(/^name:\s*(.+)$/m)?.[1]?.trim() ?? '';
  const description = yaml.match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? '';
  const tagsRaw = yaml.match(/^tags:\s*\[([^\]]*)\]/m)?.[1] ?? '';
  const tags = tagsRaw
    .split(',')
    .map((t) => t.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
  return { name, description, tags };
}

async function inspectSkill(repo: string, skillPath: string, provider: string) {
  const raw = await githubGetRaw(repo, `${skillPath}/SKILL.md`);
  if (!raw.ok) return null;
  const meta = parseFrontmatterQuick(raw.body);
  if (!meta) return null;
  return {
    identifier: `${repo}/${skillPath}`,
    name: (meta.name || skillPath.split('/').pop()) ?? skillPath,
    description: meta.description,
    tags: meta.tags,
    provider,
  };
}

// ── List skills in a repo tap ───────────────────────────────────────

async function listSkillsInRepo(repo: string, path: string): Promise<CacheEntry['skills']> {
  const cached = await readCache(repo, path);
  if (cached) return cached.skills;

  const entries = await githubGetJson<GitHubContentsEntry[]>(repo, path);
  if (!entries) return [];

  const provider = GITHUB_TAP_PROVIDERS[repo] ?? repo.split('/')[0];
  const skills: CacheEntry['skills'] = [];
  for (const entry of entries) {
    if (entry.type !== 'dir') continue;
    const dirName = entry.name;
    // Skip dotdirs and underdirs (skip dotdirs and underdirs)
    if (dirName.startsWith('.') || dirName.startsWith('_')) continue;
    const skillPath = path ? `${path}/${dirName}` : dirName;
    try {
      const meta = await inspectSkill(repo, skillPath, provider);
      if (meta) skills.push(meta);
    } catch {
      continue;
    }
  }

  await writeCache(repo, path, skills);
  return skills;
}

// ── Adapter ─────────────────────────────────────────────────────────

// Quick search: list directory names (1 API call per tap) and match against
// the query by name first.  Only fetches SKILL.md for name-matches, so a
// query like "pdf" hits in O(1) SKILL.md fetches instead of O(N).
async function quickSearch(src: RegistrySource, q: string): Promise<RegistryHit[]> {
  const query = q.trim().toLowerCase();
  if (query.length < 2) return [];
  const hits: RegistryHit[] = [];
  const seen = new Set<string>();

  for (const tap of DEFAULT_TAPS) {
    try {
      // Try the cache first (populated by previous full enumerations).
      const cached = await readCache(tap.repo, tap.path);
      if (cached) {
        for (const s of cached.skills) {
          const searchable = `${s.name} ${s.description} ${s.tags.join(' ')}`.toLowerCase();
          if (!searchable.includes(query)) continue;
          if (seen.has(s.identifier)) continue;
          seen.add(s.identifier);
          hits.push({
            id: s.identifier,
            identifier: s.identifier,
            registryId: src.id,
            name: s.name,
            description: s.description,
            source: tap.repo,
            trust: TRUSTED_REPOS.has(tap.repo) ? 'trusted' : 'community',
          });
        }
        continue;
      }

      // No cache — list directory names (1 API call) and match by name.
      const entries = await githubGetJson<GitHubContentsEntry[]>(tap.repo, tap.path.replace(/\/$/, ''));
      if (!entries) continue;
      const provider = GITHUB_TAP_PROVIDERS[tap.repo] ?? tap.repo.split('/')[0];

      for (const entry of entries) {
        if (entry.type !== 'dir') continue;
        const dirName = entry.name;
        if (dirName.startsWith('.') || dirName.startsWith('_')) continue;
        // Quick name match (no SKILL.md fetch)
        if (!dirName.toLowerCase().includes(query)) continue;

        const skillPath = tap.path ? `${tap.path}/${dirName}` : dirName;
        const identifier = `${tap.repo}/${skillPath}`;
        if (seen.has(identifier)) continue;
        seen.add(identifier);

        // Fetch SKILL.md only for name-matches (expensive, but few).
        try {
          const meta = await inspectSkill(tap.repo, skillPath, provider);
          hits.push({
            id: identifier,
            identifier,
            registryId: src.id,
            name: meta?.name ?? dirName,
            description: meta?.description ?? '',
            source: tap.repo,
            trust: TRUSTED_REPOS.has(tap.repo) ? 'trusted' : 'community',
          });
        } catch {
          continue;
        }
      }
    } catch (e: any) {
      log.debug({ repo: tap.repo, err: e?.message }, 'tap search failed');
    }
  }
  return hits;
}

// Pre-flight check: if GitHub is unreachable, fail fast instead of waiting
// for 6 taps × 3 retries × exponential backoff.
let githubReachable: boolean | null = null;
export async function checkGithubReachable(): Promise<boolean> {
  if (githubReachable !== null) return githubReachable;
  // DNS pre-check: if api.github.com resolves to localhost (hosts file
  // redirect / VPN), skip immediately — fetch would hang trying to connect
  // to localhost:443 with nothing listening.
  const { lookup } = await import('node:dns');
  const dnsOk = await new Promise<boolean>((resolve) => {
    lookup('api.github.com', (err, addr) => {
      if (err || !addr) return resolve(false);
      // Loopback = GitHub is blocked/redirected on this machine.
      resolve(addr !== '127.0.0.1' && addr !== '::1' && addr !== '0.0.0.0');
    });
  });
  if (!dnsOk) {
    githubReachable = false;
    return false;
  }
  // DNS looks good — try a quick HEAD to confirm the API is responsive.
  try {
    const res = await fetch('https://api.github.com/', { signal: AbortSignal.timeout(5000), method: 'HEAD' });
    githubReachable = res.ok || res.status === 403;
  } catch {
    githubReachable = false;
  }
  if (!githubReachable)
    {setTimeout(() => {
      githubReachable = null;
    }, 300_000);}
  return githubReachable;
}

export const githubAdapter: SkillSourceAdapter = {
  async search(src, q) {
    if (!(await checkGithubReachable())) return [];
    return quickSearch(src, q);
  },

  async fetch(id) {
    if (!(await checkGithubReachable())) throw new Error('GitHub API is unreachable');
    // id format: "owner/repo/path/to/skill-dir"
    const parts = id.split('/');
    if (parts.length < 3) throw new Error(`invalid github id "${id}"`);
    const repo = `${parts[0]}/${parts[1]}`;
    const skillPath = parts.slice(2).join('/');

    // 1. Fetch SKILL.md (raw)
    const skillMdRaw = await githubGetRaw(repo, `${skillPath}/SKILL.md`);
    if (!skillMdRaw.ok) throw new Error(`SKILL.md fetch failed for ${id} (HTTP ${skillMdRaw.status})`);
    const skillMd = skillMdRaw.body;

    // 2. Discover referenced support files
    const refs = referencedSupportPaths(skillMd);
    if (refs === null) throw new Error(`suspicious path reference in ${id} — aborting`);

    const files: Array<{ path: string; contents: string }> = [{ path: 'SKILL.md', contents: skillMd }];

    if (refs.size > 0) {
      // 3. Fetch the repo tree to validate referenced paths
      // Get default branch
      const repoInfo = await githubGetJson<{ default_branch?: string }>(repo, '');
      // The Contents API with empty path returns an array (the root listing),
      // not repo info. We need the Git API instead for default_branch.
      // Use the standard repos endpoint:
      const repoMetaUrl = `https://api.github.com/repos/${repo}`;
      let defaultBranch = 'main';
      {
        const c = new AbortController();
        const t = setTimeout(() => c.abort(), TIMEOUT_MS);
        try {
          const res = await fetch(repoMetaUrl, { signal: c.signal });
          if (res.ok) {
            const info = (await res.json()) as { default_branch?: string };
            defaultBranch = info.default_branch ?? 'main';
          }
        } finally {
          clearTimeout(t);
        }
      }

      // Fetch the full tree
      const tree = await githubGetJson<GitHubTreeData>(
        repo,
        `../../../repos/${repo}/git/trees/${defaultBranch}?recursive=1`
      );
      // The above won't work with the contents API wrapper — we need a raw URL.
      // Fetch the tree directly:
      let treeEntries: Map<string, GitHubTreeEntry> | null = null;
      {
        const treeUrl = `https://api.github.com/repos/${repo}/git/trees/${defaultBranch}?recursive=1`;
        const c = new AbortController();
        const t = setTimeout(() => c.abort(), TIMEOUT_MS);
        try {
          const res = await fetch(treeUrl, { signal: c.signal });
          if (res.ok) {
            const data = (await res.json()) as GitHubTreeData;
            if (!data.truncated && data.tree) {
              treeEntries = new Map();
              for (const entry of data.tree) {
                if (entry.path) treeEntries.set(entry.path, entry);
              }
            }
          }
        } finally {
          clearTimeout(t);
        }
      }

      const prefix = skillPath.replace(/\/$/, '');

      for (const relPath of [...refs].sort()) {
        const itemPath = `${prefix}/${relPath}`;

        if (treeEntries) {
          // Validate against tree — reject non-blob and symlink
          const item = treeEntries.get(itemPath);
          if (!item) throw new Error(`referenced file "${relPath}" not found in tree for ${id}`);
          if (item.type !== 'blob') throw new Error(`referenced file "${relPath}" is not a blob for ${id}`);
          if (item.mode === '120000') throw new Error(`referenced file "${relPath}" is a symlink for ${id}`);
        }

        // Fetch the file content
        const fileRaw = await githubGetRaw(repo, itemPath);
        if (!fileRaw.ok) throw new Error(`referenced file "${relPath}" fetch failed for ${id}`);
        files.push({ path: relPath, contents: fileRaw.body });
      }
    }

    return {
      files,
      source: repo,
    };
  },
};
