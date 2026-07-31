/** skills.sh adapter — wraps the existing searchHub/downloadHub primitives
 *  from skill.ts into the SkillSourceAdapter contract.
 *  Endpoint: GET {base}/api/search?q=… (skills.sh-compatible hubs). */
import type { RegistrySource, RegistryHit } from "@/services/plugins/registry.js";
import type { SkillSourceAdapter, SkillBundle } from "./types.js";
import { searchHub, downloadHub } from "@/services/skills/skill.js";

export const skillshAdapter: SkillSourceAdapter = {
  async search(src, q) {
    const hits = await searchHub(q, src.baseUrl);
    return hits.map((s): RegistryHit => ({
      id: s.id,
      identifier: s.id,       // owner/repo/slug — stable across skills.sh mirrors
      registryId: src.id,
      name: s.name,
      source: s.source,
      installs: s.installs,
      trust: "community",
    }));
  },

  async fetch(id, src) {
    const files = await downloadHub(id, src.baseUrl);
    if (files.length === 0) throw new Error(`hub returned no files for "${id}"`);
    return { files, source: id.split("/").slice(0, 2).join("/") };
  },
};
