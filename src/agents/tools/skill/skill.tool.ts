// Skill tool — load an installed skill's full content (SKILL.md) into the
// current conversation context. When the embedded dsh host is up, loads
// through ctx.skills — the same catalog the dsh side serves (its
// @lucky/dsh-skill provider mirrors this install root); the local dir is the
// fallback for CLI / no-host runs.
import { z } from 'zod';
import { lcTool, ToolMeta } from '@/agents/core/tool.js';
import { isDshHostReady, getDshContext } from '@/dsh/host.js';

/** Structural face of the dsh skills registry (real interface is peer-only). */
interface DshSkillsFace {
  list(lookup?: { cwd?: string }): Promise<Array<{ name: string }> | undefined>;
  get(
    name: string,
    lookup?: { cwd?: string }
  ): Promise<{ content: string; resourceBase?: { kind: string; path?: string } } | undefined>;
}

export const skillTool = ToolMeta({ displayKeys: ['name'], readOnly: true })(
  lcTool(
    async ({ name }: { name: string }) => {
      const { load, list, getDisabled, preprocessSkillContent } = await import('@/services/skills/skill.js');
      const { getActiveSessionId } = await import('@/services/session/active.js');
      const sid = getActiveSessionId() ?? undefined;
      const notFound = async (): Promise<string> => {
        const installed = await list();
        return `Skill "${name}" not found. Available: ${installed.map((s: any) => s.name).join(', ') || '(none)'}`;
      };
      // Disabled = invisible to the model on both paths (lucky's disable gate
      // owns availability; the dsh catalog has no notion of it).
      if ((await getDisabled()).has(name)) return await notFound();
      if (isDshHostReady()) {
        try {
          const ctx = await getDshContext();
          const skills = (ctx as unknown as { skills?: DshSkillsFace }).skills;
          if (skills) {
            const lookup = { cwd: process.cwd() };
            const summary = (await skills.list(lookup))?.find((s) => s.name === name);
            const skill = summary ? await skills.get(name, lookup) : undefined;
            if (skill && typeof skill.content === 'string') {
              const { recordSkillUsage } = await import('@/services/skills/skill-usage.js');
              recordSkillUsage(name);
              // Same base-dir prefix + ${CLAUDE_SKILL_DIR}/${CLAUDE_SESSION_ID}
              // substitution the local loader applies.
              const dir = skill.resourceBase?.kind === 'directory' ? skill.resourceBase.path : undefined;
              const prefix = dir ? `Base directory for this skill: ${dir}\n\n` : '';
              return `${prefix}${preprocessSkillContent(skill.content, dir, sid)}`;
            }
            return await notFound();
          }
        } catch {
          /* fall through to the local dir */
        }
      }
      const prompt = await load(name, sid);
      if (!prompt) return await notFound();
      const { recordSkillUsage } = await import('@/services/skills/skill-usage.js');
      recordSkillUsage(name);
      return prompt;
    },
    {
      name: 'skill',
      description:
        "Load an installed skill's full content into the current conversation context. " +
        'Returns the complete SKILL.md prompt for the named skill, giving the agent access to its ' +
        'specialized knowledge, workflows, and tool integrations. ' +
        'Use this tool when the user asks to use or activate a specific skill, ' +
        'or when a task requires capabilities provided by an installed skill. ' +
        'If the skill is not found, a list of installed skills is returned.',
      schema: z.object({
        name: z.string().describe("The name of the installed skill to load. E.g., 'skill-creator', 'pdf', 'xlsx'."),
      }),
    }
  )
);
