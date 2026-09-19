/**
 * Lucky-skill plugin — mounts dsh's own filesystem skill provider over the two
 * roots lucky owns: `~/.lucky/skills` (the user's installed skills) and the
 * `.agents/skills` root lucky's own tree carries. Discovery, `SKILL.md`
 * frontmatter parsing, invocation policy and the catalog watch are all dsh's
 * (`skill-filesystem`); lucky contributes the roots and nothing else, so the
 * catalog dsh discovers is exactly the one lucky's hub installs into.
 *
 * Both roots ride one provider, the same way: dsh's project-agents root is
 * resolved against the session's workspace, which for lucky's own tree is
 * never the session's project — so the skills the tree carries have to be a
 * root of lucky's, not dsh's project discovery.
 *
 * The roots are resolved here rather than in the composition patch: a `!!js`
 * expression sees the loader context and the Node globals, not lucky's own
 * home helper, and deriving `~/.lucky` a second time in YAML is the kind of
 * duplicate this plugin exists to avoid.
 *
 * `includeDefaultRoots` is off — the preset's own `skill-filesystem` row
 * already covers the project and user roots; this row adds lucky's roots to
 * the global layer, where the registry merges it under the preset's.
 */

import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { PROJECT_SKILLS_DIR, USER_SKILLS_DIR } from '@lucky/skill/skill.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-skill'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['skills'] as const

/** Plugin configuration schema (no options — the skill roots are lucky's own). */
export const Config = z.object({})
export interface ResolvedConfig extends Record<string, unknown> {}

export async function apply(ctx: Context, _config: ResolvedConfig): Promise<void> {
  const mod = await import('@deepseek-ai/dsh-skill-filesystem')
  // Every field is filled explicitly: a direct `ctx.plugin` bypasses the
  // Schemastery defaults the config loader would otherwise apply.
  ctx.plugin(
    { name: mod.name, apply: mod.apply, inject: mod.inject, Config: mod.Config },
    {
      providerName: 'lucky',
      includeDefaultRoots: false,
      customSkillDirs: [USER_SKILLS_DIR, ...(PROJECT_SKILLS_DIR ? [PROJECT_SKILLS_DIR] : [])],
      watch: true,
      watchUsePolling: false,
      watchStabilityThresholdMs: 200,
      watchPollIntervalMs: 100,
      watchMaxProjects: 128,
      watchFollowSymlinks: true,
    },
  )
}
