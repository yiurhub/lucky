/** Claude marketplace adapter (hermes ClaudeMarketplaceSource, skills_hub.py:2720).
 *  Index: raw Contents API fetch of `.claude-plugin/marketplace.json` per repo.
 *  Known marketplaces: `anthropics/skills`, `aiskillstore/marketplace`.
 *  `fetch` delegates to the `github` adapter (rewrites `source`). */
import type { RegistrySource, RegistryHit } from "@/services/plugins/registry.js";
import type { SkillSourceAdapter, SkillBundle } from "./types.js";
import { checkGithubReachable } from "./github.js";

const TIMEOUT_MS = 30_000;
const KNOWN_MARKETPLACES = ["anthropics/skills", "aiskillstore/marketplace"];

interface MarketplaceEntry {
  name: string;
  description?: string;
  path?: string;       // relative path inside the repo (e.g. "skills/pdf")
  identifier?: string; // github-style id if provided
}

interface MarketplaceIndex { entries?: MarketplaceEntry[]; skills?: MarketplaceEntry[] }

async function githubRawFetch(repo: string, path: string): Promise<string | null> {
  const url = `https://api.github.com/repos/${repo}/contents/${path}`;
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: c.signal,
      headers: { Accept: "application/vnd.github.v3.raw" },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch { return null; }
  finally { clearTimeout(t); }
}

export const claudeMarketplaceAdapter: SkillSourceAdapter = {
  async search(src, q) {
    if (!(await checkGithubReachable())) return [];
    const query = q.trim().toLowerCase();
    if (query.length < 2) return [];
    const hits: RegistryHit[] = [];
    for (const repo of KNOWN_MARKETPLACES) {
      try {
        const raw = await githubRawFetch(repo, ".claude-plugin/marketplace.json");
        if (!raw) continue;
        const idx: MarketplaceIndex = JSON.parse(raw);
        const entries = idx.entries ?? idx.skills ?? [];
        for (const e of entries) {
          const text = `${e.name} ${e.description ?? ""}`.toLowerCase();
          if (!text.includes(query)) continue;
          const skillPath = e.path ?? e.name;
          const identifier = e.identifier ?? `${repo}/${skillPath}`;
          const repoSplit = repo.split("/");
          const trusted = repo === "anthropics/skills" || repo === "aiskillstore/marketplace"
            ? "trusted" as const : "community" as const;
          hits.push({
            id: identifier,
            identifier,
            registryId: src.id,
            name: e.name,
            description: e.description,
            source: repo,
            trust: trusted,
          });
        }
      } catch { continue; }
    }
    return hits;
  },

  async fetch(id, _src) {
    // Delegate to the github adapter — same Contents/Trees API mechanism.
    const { SKILL_ADAPTERS } = await import("./index.js");
    // Determine the repo from the id (first two path segments)
    const parts = id.split("/");
    if (parts.length < 3) throw new Error(`invalid marketplace id "${id}"`);
    const fakeSrc = { baseUrl: "https://api.github.com", adapter: "github" } as RegistrySource;
    return SKILL_ADAPTERS.github.fetch(id, fakeSrc);
  },
};
