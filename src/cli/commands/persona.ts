import { Command } from 'commander';

/** `lucky persona list|switch|current` (alias `char`) — character registry. */
export function createPersonaCommand(): Command {
  const personaCmd = new Command('persona');
  personaCmd.alias('char');
  personaCmd.description('Character / persona commands');

  personaCmd
    .command('list')
    .description('List characters')
    .action(async () => {
      const { listPersonas } = await import('@/services/persona/persona.js');
      const chars = await listPersonas();
      chars.forEach((c) => console.log(`  ${c.id} — ${c.name}`));
      if (!chars.length) console.log('No characters. Add JSON files to ~/.lucky/characters/');
    });

  personaCmd
    .command('switch')
    .arguments('<id>')
    .description('Switch character')
    .action(async (id: string) => {
      const { setActivePersona, getActivePersona } = await import('@/services/persona/persona.js');
      if (await setActivePersona(id)) console.log(`Switched to: ${(await getActivePersona()).name}`);
      else console.log(`Character "${id}" not found`);
    });

  personaCmd
    .command('current')
    .description('Show current character')
    .action(async () => {
      const { getActivePersona } = await import('@/services/persona/persona.js');
      const c = await getActivePersona();
      console.log(`${c.id} — ${c.name}\n${c.character}`);
    });

  return personaCmd;
}
