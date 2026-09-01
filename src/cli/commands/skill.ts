import { Command } from 'commander';

/** `lucky skill list|search|install|autolearn` — skill registry ops.
 *  Search and install now go through the unified multi-source hub. */
export function createSkillCommand(): Command {
  const skillCmd = new Command('skill');
  skillCmd.description('Skill management commands');

  skillCmd
    .addCommand(
      new Command('list').description('List installed skills').action(async () => {
        const { list } = await import('@/services/skills/skill.js');
        const skills = await list();
        if (!skills.length) {
          console.log('No skills installed.');
          return;
        }
        for (const s of skills) console.log(`  ${s.name}: ${s.description}  [${s.source}]`);
      })
    )
    .addCommand(
      new Command('search')
        .arguments('<keyword>')
        .description('Search across all enabled skill sources')
        .action(async (keyword: string) => {
          const { search: unifiedSearch } = await import('@/services/registries.js');
          const { results, errors } = await unifiedSearch('skill', keyword);
          if (!results.length) {
            console.log('No matches.');
            if (errors.length) console.error(`  Errors: ${errors.join('; ')}`);
            return;
          }
          const trustLabel: Record<string, string> = { builtin: '★', trusted: '✓', community: '·' };
          for (const r of results)
            {console.log(`  [${trustLabel[r.trust] ?? r.trust}] ${r.name} — ${r.source}  (${r.registryId})`);}
        })
    )
    .addCommand(
      new Command('install')
        .arguments('<id>')
        .option('-f, --from <registryId>', 'Source registry id')
        .description('Install a skill from any enabled source')
        .action(async (id: string, opts: { from?: string }) => {
          const { install } = await import('@/services/skills/skill.js');
          const r = await install(id, opts.from);
          if (!r.ok) console.log(r.error);
          else console.log(`Installed "${id}".`);
        })
    )
    // Toggle auto-learn (skill auto-generation pipeline). Off by default
    // — turning it on lets the agent crystallise successful trajectories
    // into reusable SKILL.md files via the 5-stage pipeline.
    .addCommand(
      new Command('autolearn')
        .arguments('<enabled>')
        .description('Enable or disable skill auto-generation: lucky skill autolearn on|off')
        .action(async (enabled: string) => {
          const on = enabled.toLowerCase() === 'on' || enabled === 'true' || enabled === '1';
          const off = enabled.toLowerCase() === 'off' || enabled === 'false' || enabled === '0';
          if (!on && !off) {
            console.log(`Invalid value "${enabled}". Use "on" or "off".`);
            process.exitCode = 1;
            return;
          }
          const { loadConfig, writeConfig } = await import('@/config/index.js');
          const cfg = loadConfig();
          writeConfig({ ...cfg, skill: { ...(cfg.skill ?? { autoLearn: false, minToolCalls: 5 }), autoLearn: on } });
          console.log(`skill.autoLearn = ${on}`);
        })
    );

  return skillCmd;
}
