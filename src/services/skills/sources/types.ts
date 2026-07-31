/** Shared types for the multi-source skill adapters.
 *  Each adapter implements {@link SkillSourceAdapter} — `registry.ts` and
 *  `skill.ts` both import the adapter map from `./index.ts`. */
import type { RegistrySource, RegistryHit } from "@/services/plugins/registry.js";

/** Discriminator union — each value selects one adapter module. */
export type SkillAdapter =
  | "skillsh"
  | "github"
  | "claude-marketplace"
  | "clawhub"
  | "lobehub"
  | "well-known"
  | "url";

/** The result of a successful `fetch` — the files to write to disk. */
export interface SkillBundle {
  files: Array<{ path: string; contents: string }>;
  /** Namespace / owner-repo label for the sidecar source field. */
  source: string;
}

/** Uniform contract every skill source adapter exposes. */
export interface SkillSourceAdapter {
  search(src: RegistrySource, q: string): Promise<RegistryHit[]>;
  /** Resolve an install id → files to write. Throws on network / HTTP failure
   *  so the caller can decide whether to surface the error. */
  fetch(id: string, src: RegistrySource): Promise<SkillBundle>;
}
