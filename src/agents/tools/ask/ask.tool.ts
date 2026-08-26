// Ask tool (Claude Code parity). CC-parity AskUserQuestion: the model passes
// a `questions` array (1–4), each with its own option set + multiSelect
// toggle. The body never runs directly — the agent loop intercepts the tool
// name, parks for the answer set, and formats the answer map itself.
import { z } from 'zod';
import { lcTool, ToolMeta, InteractiveType } from '@/agents/core/tool.js';

export const askTool = ToolMeta({
  displayKeys: ['questions'],
  customLabel: (args: any) => {
    const qs = Array.isArray(args?.questions) ? args.questions : [];
    if (qs.length === 0) return '';
    const first = String(qs[0]?.question ?? '').trim();
    if (!first) return '';
    // CC: tool call row shows the first question text, with a (+N) tail when
    // multiple questions ride the same ask call so the transcript doesn't
    // pretend it's the only question.
    return qs.length === 1 ? first : `${first} (+${qs.length - 1})`;
  },
  interactive: InteractiveType.Ask,
  readOnly: true,
})(
  lcTool(
    async () => {
      // Intercepted by name in the agent loop's executeTools: it parks for the
      // question set and formats the answer map itself. This body is never
      // reached — a throw keeps a stray direct invoke honest instead of silently
      // no-op'ing if the interception is ever bypassed.
      throw new Error('ask is intercepted by the agent loop and must not be invoked directly.');
    },
    {
      name: 'ask',
      description:
        'Ask the user a question. Pass `questions` (1–4), each with a short `header` (tab label), 2–4 `options` ' +
        '(each `{label, description?, preview?}`), and a `multiSelect` flag. Answers come back as a ' +
        '`question → answer` map; multi-select answers are comma-joined. Use this when you need human input ' +
        'before proceeding: confirming destructive actions, choosing between approaches, clarifying ' +
        'ambiguous requests. Prefer passing multiple questions at once when several independent decisions ' +
        'are needed at the same time.',
      schema: z.object({
        questions: z
          .array(
            z.object({
              question: z.string().describe('The full question text. Also the key the answer is returned under.'),
              header: z.string().describe('Short tab label for this question (≤ a few words).'),
              options: z
                .array(
                  z.object({
                    label: z.string(),
                    description: z.string().optional(),
                    preview: z.string().optional(),
                  })
                )
                .min(2)
                .max(4),
              multiSelect: z.boolean().optional(),
            })
          )
          .min(1)
          .max(4),
      }),
    }
  )
);
