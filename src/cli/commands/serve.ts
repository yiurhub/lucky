import { Command } from 'commander';

/** `lucky serve` — start the Hono HTTP server + WebSocket events. */
export function createServeCommand(): Command {
  return new Command('serve')
    .description('Start lucky server (API + WebSocket)')
    .option('--dangerously-skip-permissions', 'Bypass all tool permission prompts (bypass-permissions mode)')
    .option('--permission-mode <mode>', 'Permission mode: default|plan|acceptEdits|bypassPermissions')
    .action(async () => {
      const { serve } = await import('@/api/server.js');
      await serve();
    });
}
