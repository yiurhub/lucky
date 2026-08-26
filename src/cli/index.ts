import { Command } from 'commander';
import pkg from '../../package.json' with { type: 'json' };
import { registerCommands } from './commands/register.js';

export const program = new Command();

program
  .name('lucky')
  .description('Lucky — dsh-native agent host: HTTP API + embedded deepseek-harness web UI')
  .version(pkg.version, '-v, --version');

registerCommands(program);

export default program;
