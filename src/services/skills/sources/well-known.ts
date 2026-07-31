/** .well-known/skills adapter (hermes WellKnownSkillSource, skills_hub.py:1185).
 *  Fetches `{base}/.well-known/skills/index.json`, where `base` is extracted
 *  from the search query (which must be a URL). Each entry advertises
 *  `name`, `description`, and `files` (default ["SKILL.md"]). */
import type { RegistrySource, RegistryHit } from "@/services/plugins/registry.js";
import type { SkillSourceAdapter, SkillBundle } from "./types.js";

const TIMEOUT_MS = 30_000;

interface WellKnownEntry {
  name: string;
  description?: string;
  files?: string[];
  url?: string;
}

interface WellKnownIndex { skills?: WellKnownEntry[] }

async function httpGet<T>(url: string): Promise<T> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: c.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    return await res.json() as T;
  } finally { clearTimeout(t); }
}

/** Extract a well-known base URL from a query string.  Returns null when
 *  the query doesn't look like a URL (so the search can no-op gracefully). */
function extractBaseUrl(q: string): string | null {
  try {
    const url = new URL(q.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.protocol}//${url.host}`;
  } catch { return null; }
}

export const wellKnownAdapter: SkillSourceAdapter = {
  async search(src, q) {
    const base = extractBaseUrl(q);
    if (!base) return [];
    try {
      const idx = await httpGet<WellKnownIndex>(`${base}/.well-known/skills/index.json`);
      return (idx.skills ?? []).map((s): RegistryHit => ({
        id: `well-known:${base}/${s.name}`,
        identifier: `well-known:${base}/${s.name}`,
        registryId: src.id,
        name: s.name,
        description: s.description,
        source: base,
        trust: "community",
      }));
    } catch { return []; }
  },

  async fetch(id, src) {
    // id format: "well-known:<base>/<name>"
    const withoutPrefix = id.replace(/^well-known:/, "");
    const slash = withoutPrefix.indexOf("/");
    if (slash < 0) throw new Error(`invalid well-known id "${id}"`);
    const base = withoutPrefix.slice(0, slash);
    const name = withoutPrefix.slice(slash + 1);

    const idx = await httpGet<WellKnownIndex>(`${base}/.well-known/skills/index.json`);
    const entry = (idx.skills ?? []).find((s) => s.name === name);
    if (!entry) throw new Error(`skill "${name}" not found in well-known index at ${base}`);

    const filesToFetch = entry.files ?? ["SKILL.md"];
    const files: Array<{ path: string; contents: string }> = [];
    for (const relPath of filesToFetch) {
      const fileUrl = entry.url
        ? `${entry.url}/${relPath}`
        : `${base}/.well-known/skills/${name}/${relPath}`;
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), TIMEOUT_MS);
      try {
        const res = await fetch(fileUrl, { signal: c.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${relPath}`);
        files.push({ path: relPath, contents: await res.text() });
      } finally { clearTimeout(t); }
    }
    if (files.length === 0) throw new Error(`no files fetched for "${name}"`);
    return { files, source: base };
  },
};
