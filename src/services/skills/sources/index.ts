/** Adapter registry — single source of truth for skill source dispatch.
 *  Both `registry.ts` and `skill.ts` import from here so adapter selection
 *  is never duplicated. */
import type { SkillAdapter, SkillSourceAdapter } from "./types.js";

import { skillshAdapter } from "./skillsh.js";
import { githubAdapter } from "./github.js";
import { claudeMarketplaceAdapter } from "./claude-marketplace.js";
import { clawhubAdapter } from "./clawhub.js";
import { lobehubAdapter } from "./lobehub.js";
import { wellKnownAdapter } from "./well-known.js";
import { urlAdapter } from "./url.js";

export const SKILL_ADAPTERS: Record<SkillAdapter, SkillSourceAdapter> = {
  skillsh: skillshAdapter,
  github: githubAdapter,
  "claude-marketplace": claudeMarketplaceAdapter,
  clawhub: clawhubAdapter,
  lobehub: lobehubAdapter,
  "well-known": wellKnownAdapter,
  url: urlAdapter,
};
