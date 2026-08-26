/** Async inter-agent messaging (CC `SendMessage` parity). Distinct from
 *  `subagent`: that delegates a task and blocks for the reply; this fires
 *  a message at an existing peer and returns immediately. The peer's turn
 *  runs detached via `dispatch.runAgentBackground`; its reply lands in the
 *  caller's thread as a system message when it settles. */
import { z } from 'zod';
import { lcTool, ToolMeta } from '@/agents/core/tool.js';
import { DEFAULT_SESSION } from '@/agents/core/state.js';

export const sendMessageTool = ToolMeta({ displayKeys: ['name'] })(
  lcTool(
    async ({ name, message }: { name: string | string[]; message: string }, config?: any) => {
      const { getAgent } = await import('@/agents/core/registry.js');
      const { dispatch } = await import('@/agents/coordinator/index.js');
      const parentSessionId = (config?.configurable?.sessionId as string | undefined) ?? DEFAULT_SESSION;
      const mode = config?.configurable?.mode;
      const names = (Array.isArray(name) ? name : [name]).map((n) => String(n).trim()).filter(Boolean);
      if (!names.length) return `[send_message] \`name\` is required.`;
      if (!message?.trim()) return `[send_message] \`message\` must be non-empty.`;
      return names
        .map((n) => {
          const target = getAgent(n);
          if (!target) return `[@${n} error] no agent registered under "@${n}".`;
          const id = dispatch.runAgentBackground({
            agentName: n,
            prompt: message,
            sessionId: target.sessionId,
            parentSessionId,
            mode,
          });
          return `[@${n} launched] running in the background; you'll be notified when it finishes (task ${id}).`;
        })
        .join('\n\n---\n\n');
    },
    {
      name: 'send_message',
      description:
        "Send a message to one or more registered peer agents and return immediately — each target runs its next turn in the background, in its OWN session. Use this for asynchronous communication (telling a peer something, asking it to look into a side question) when you don't need the reply inline the way `subagent(name, prompt)` gives it. Pick targets from the `<team>` roster (names without the leading `@`). When each peer finishes, its reply is written into your thread as a system message so you can act on it next turn.",
      schema: z.object({
        name: z
          .union([z.string(), z.array(z.string())])
          .describe('One registered agent name, or an array of them (without the leading `@`).'),
        message: z.string().describe("The message to deliver; it becomes the target's next user prompt."),
      }),
    }
  )
);
