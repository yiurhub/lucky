// stop_task — CC TaskStop parity: abort a running background sub-agent by its
// task id (returned by `subagent` with background=true). Aborts the agent's
// AbortController so the turn loop unwinds; the registry status flips to
// "killed" and the parent session gets a "(stopped by user)" notification.
import { z } from 'zod';
import { lcTool, ToolMeta } from '@/agents/core/tool.js';

export const stopTaskTool = ToolMeta({ displayKeys: ['taskId'] })(
  lcTool(
    async ({ taskId }: { taskId: string }) => {
      const { stopAgent, listBgAgents } = await import('@/agents/coordinator/dispatch/task.js');
      if (stopAgent(taskId)) return `Stopped background task ${taskId}.`;
      const live = listBgAgents()
        .filter((b) => !b.done)
        .map((b) => b.id);
      return live.length
        ? `Task ${taskId} not found or already settled. Live background tasks: ${live.join(', ')}`
        : `Task ${taskId} not found. No background tasks are running.`;
    },
    {
      name: 'stop_task',
      description:
        'Stop a running background sub-agent by its task id (the id returned by subagent with background=true). ' +
        'Useful when a background agent is running too long, looping, or the user wants it cancelled. ' +
        "The agent's work is interrupted and its status becomes killed.",
      schema: z.object({
        taskId: z.string().describe("The background task id to stop (e.g. 'agent_1a2b3c4d5e6f7890')."),
      }),
    }
  )
);
