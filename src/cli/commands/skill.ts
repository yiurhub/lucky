import { Command } from "commander";

const SESSION_OPTION = { flags: "-s, --session <id>", description: "Session ID", defaultValue: "main" };

/** `lucky skill list|search|install|autolearn` — skill registry ops. */
export function createSkillCommand(): Command {
  const skillCmd = new Command("skill");
  skillCmd.description("Skill management commands");

  skillCmd
    .addCommand(new Command("list").description("List installed skills").action(async () => {
      const { list } = await import("@/services/skills/skill.js");
      const skills = await list();
      if (!skills.length) { console.log("No skills installed."); return; }
      for (const s of skills) console.log(`  ${s.name}: ${s.description}  [${s.source}]`);
    }))
    .addCommand(new Command("search").arguments("<keyword>").description("Search installed skills").action(async (keyword: string) => {
      const { search } = await import("@/services/skills/skill.js");
      const skills = await search(keyword);
      if (!skills.length) { console.log("No matches."); return; }
      for (const s of skills) console.log(`  ${s.name}: ${s.description}`);
    }))
    .addCommand(new Command("install").arguments("<name>").description("Install a skill from the default registry").action(async (name: string) => {
      const { install } = await import("@/services/skills/skill.js");
      const r = await install(name);
      if (!r.ok) console.log(r.error);
      else console.log(`Installed "${name}".`);
    }))
    // Toggle auto-learn (skill auto-generation pipeline). Off by default
    // — turning it on lets the agent crystallise successful trajectories
    // into reusable SKILL.md files via the 5-stage pipeline.
    .addCommand(new Command("autolearn")
      .arguments("<enabled>")
      .description("Enable or disable skill auto-generation: lucky skill autolearn on|off")
      .action(async (enabled: string) => {
        const on = enabled.toLowerCase() === "on" || enabled === "true" || enabled === "1";
        const off = enabled.toLowerCase() === "off" || enabled === "false" || enabled === "0";
        if (!on && !off) {
          console.log(`Invalid value "${enabled}". Use "on" or "off".`);
          process.exitCode = 1;
          return;
        }
        const { loadConfig, writeConfig } = await import("@/config/index.js");
        const cfg = loadConfig();
        writeConfig({ ...cfg, skill: { ...(cfg.skill ?? { autoLearn: false, minToolCalls: 5 }), autoLearn: on } });
        console.log(`skill.autoLearn = ${on}`);
      }));

  return skillCmd;
}