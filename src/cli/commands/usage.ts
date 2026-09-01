import { Command } from 'commander';

/** `lucky usage aggregate|session` — token/cost stats. Hits the local HTTP
 *  API rather than touching the DB directly so the same surface as the UI. */
export function createUsageCommand(): Command {
  const usageCmd = new Command('usage').description('Token and cost usage statistics');

  usageCmd
    .command('aggregate')
    .description('Show aggregate usage across all sessions')
    .option('-d, --days <n>', 'Number of days to aggregate', '30')
    .action(async (options: { days: string }) => {
      const days = Number(options.days);
      const response = await fetch(`http://localhost:14521/api/v1/usage/aggregate?days=${days}`);
      if (!response.ok) {
        console.log(`Error: ${response.status} ${response.statusText}`);
        process.exitCode = 1;
        return;
      }
      const data = (await response.json()) as {
        days: number;
        rangeStart: string;
        rangeEnd: string;
        all: {
          totalCost: number;
          totalTokens: number;
          byModel: Array<{ model: string; cost: number; tokens: number }>;
        };
        bySession: Array<{ id: string; totalCost: number; byModel: Array<{ model: string; cost: number }> }>;
      };
      console.log(`Aggregate usage (${data.days} days, ${data.rangeStart} → ${data.rangeEnd})`);
      console.log(`Total cost: $${data.all.totalCost.toFixed(4)}`);
      console.log(`Total tokens: ${data.all.totalTokens.toLocaleString()}`);
      if (data.all.byModel.length) {
        console.log('\nBy model:');
        for (const m of data.all.byModel) {
          console.log(`  ${m.model}: $${m.cost.toFixed(4)} (${m.tokens.toLocaleString()} tokens)`);
        }
      }
    });

  // Separate chain — Commander's `.action()` returns the command it was called
  // on, so chaining `.command("session")` after aggregate's action would nest
  // session UNDER aggregate (making `lucky usage session` unreachable).
  usageCmd
    .command('session')
    .arguments('<sessionId>')
    .description('Show usage for a specific session')
    .action(async (sessionId: string) => {
      const response = await fetch(`http://localhost:14521/api/v1/sessions/${sessionId}/usage`);
      if (!response.ok) {
        console.log(`Error: Session not found`);
        process.exitCode = 1;
        return;
      }
      const data = (await response.json()) as {
        cost: number;
        tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
        contextWindowFillPct: number;
        model: string;
      };
      console.log(`Session: ${sessionId}`);
      console.log(`Model: ${data.model}`);
      console.log(`Cost: $${data.cost.toFixed(4)}`);
      console.log(`Tokens: ${data.tokens.input.toLocaleString()} input, ${data.tokens.output.toLocaleString()} output`);
      if (data.tokens.cacheRead > 0)
        {console.log(
          `Cache: ${data.tokens.cacheRead.toLocaleString()} read, ${data.tokens.cacheWrite.toLocaleString()} write`
        );}
      console.log(`Context window: ${Math.round(data.contextWindowFillPct * 100)}% filled`);
    });

  return usageCmd;
}
