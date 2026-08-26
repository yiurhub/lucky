import { Command } from 'commander';

/** `lucky compact [sessionId]` — summarize older messages and replace them
 *  with the summary in the session's checkpoint. */
export function createCompactCommand(): Command {
  return new Command('compact')
    .arguments('[sessionId]')
    .option('-s, --session <id>', 'Session ID (positional arg takes precedence)', 'main')
    .option('-p, --prompt <text>', 'Summarization prompt (overrides default)')
    .description('Compact a session: summarize older messages and replace them with the summary')
    .action(async (sessionIdArg: string | undefined, options: { session: string; prompt?: string }) => {
      const { compactSession } = await import('@/agents/index.js');
      const result = await compactSession(sessionIdArg ?? options.session, options.prompt);
      console.log(result);
    });
}
