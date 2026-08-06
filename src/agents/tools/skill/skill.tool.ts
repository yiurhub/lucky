// Skill tool — load an installed skill's full content (SKILL.md) into the
// current conversation context. The skill registry lives at @/services/skill.js.
import { z } from "zod";
import { lcTool, ToolMeta } from "@/agents/core/tool.js";

export const skillTool = ToolMeta({ displayKeys: ["name"], readOnly: true })(
  lcTool(
    async ({ name }: { name: string }) => {
      const { load, list } = await import("@/services/skills/skill.js");
      const { getActiveSessionId } = await import("@/services/session/active.js");
      const prompt = await load(name, getActiveSessionId() ?? undefined);
      if (!prompt) {
        const installed = await list();
        return `Skill "${name}" not found. Available: ${installed.map((s: any) => s.name).join(", ") || "(none)"}`;
      }
      const { recordSkillUsage } = await import("@/services/skills/skill-usage.js");
      recordSkillUsage(name);
      return prompt;
    },
    {
      name: "skill",
      description:
        "Load an installed skill's full content into the current conversation context. " +
        "Returns the complete SKILL.md prompt for the named skill, giving the agent access to its " +
        "specialized knowledge, workflows, and tool integrations. " +
        "Use this tool when the user asks to use or activate a specific skill, " +
        "or when a task requires capabilities provided by an installed skill. " +
        "If the skill is not found, a list of installed skills is returned.",
      schema: z.object({
        name: z
          .string()
          .describe("The name of the installed skill to load. E.g., 'skill-creator', 'pdf', 'xlsx'."),
      }),
    },
  ),
);
