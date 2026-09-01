import { Command } from 'commander';
import { createServeCommand } from './serve.js';
import { createTaskCommand } from './task.js';
import { createFilesystemCommands } from './filesystem.js';
import { createSkillCommand } from './skill.js';
import { createCronCommand } from './cron.js';
import { createUsageCommand } from './usage.js';
import { createKnowledgeCommand } from './knowledge.js';
import mcpCommand from './mcp.js';
import { createPersonaCommand } from './persona.js';
import { createCompactCommand } from './compact.js';
import { createCheckpointsCommand } from './checkpoints.js';
import { createPluginCommand } from './plugin.js';
import { createMigrateSessionsCommand } from './migrate-sessions.js';

/** Register every CLI subcommand on the given `program`. Each factory lives
 *  in its own file under `commands/`; this module is the only place that
 *  knows the full command set. The split mirrors CC's CLI surface
 *  (single binary, lazy subcommand dispatch) and keeps `cli/index.ts`
 *  to ~30 lines of version + dispatch. */
export function registerCommands(program: Command): void {
  program.addCommand(createServeCommand());
  program.addCommand(createTaskCommand());
  program.addCommand(createFilesystemCommands());
  program.addCommand(createSkillCommand());
  program.addCommand(createCronCommand());
  program.addCommand(createUsageCommand());
  program.addCommand(createKnowledgeCommand());
  program.addCommand(mcpCommand);
  program.addCommand(createPersonaCommand());
  program.addCommand(createCompactCommand());
  program.addCommand(createCheckpointsCommand());
  program.addCommand(createPluginCommand());
  program.addCommand(createMigrateSessionsCommand());
}
