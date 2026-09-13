// Live2D stage tools. Declared here — not in the pet renderer — so the dsh
// tool registry is the single source of the model-facing schema, description
// and card hints; `@lucky/dsh-tool-live2d` projects this array into
// ctx.tools. Execution is client-side: the renderer runs the body when the
// chat SSE forwards the call frame, and the host-side body below only
// reports that. Argument checking lives with the stage, which drops unknown
// expression / motion / parameter names instead of failing the call.
import { z } from 'zod';
import { defineTool, ToolMeta, type LuckyTool } from '../core.js';

/** Result the model reads back — the pet renderer owns the actual stage work. */
const EXECUTED_CLIENT_SIDE = 'executed client-side by the Live2D renderer';

export const live2dExpressionTool = ToolMeta({ displayKeys: ['name'] })(
  defineTool(async (args) => `${args.name}: ${EXECUTED_CLIENT_SIDE}`, {
    name: 'live2d_expression',
    description:
      "Switch the avatar's facial expression to convey the current conversational tone " +
      '(happy, surprised, shy, sleepy, etc.). The default `mode=replace` makes the new ' +
      'expression take over (the previous one fades out). Set `mode=stack` to add the new ' +
      'expression on top of whatever is currently playing without fading the old one out — ' +
      'use this for additive looks that should coexist (e.g. hide the left ponytail AND the ' +
      'right ponytail). Stacked expressions accumulate per the model file Blend rules ' +
      '(Add / Multiply / Overwrite). Call `live2d_expression_stack_control` to clear the stack.',
    schema: z.object({
      name: z
        .string()
        .describe(
          "The expression name to switch to. Must be one of the avatar's registered " +
            'expressions (any category in the persona’s expression registry).'
        ),
      mode: z
        .enum(['replace', 'stack'])
        .default('replace')
        .describe(
          '`replace` (default): swap to the named expression, fading out the previous one. ' +
            '`stack`: add on top of the current expression(s) without fading them out — ' +
            'useful for additive looks that should coexist.'
        ),
    }),
  })
);

export const live2dExpressionStackControlTool = ToolMeta({ displayKeys: ['action'] })(
  defineTool(async (args) => `${args.action}: ${EXECUTED_CLIENT_SIDE}`, {
    name: 'live2d_expression_stack_control',
    description:
      "Manipulate the live2d expression stack. action='reset' clears every previously " +
      'stacked expression and returns the avatar to its default parameters. ' +
      "action='restore' undoes the most recent `mode='stack'` call — removes the expression " +
      'added last while keeping everything it was stacked on. No-op when there’s nothing ' +
      'to undo or reset.',
    schema: z.object({
      action: z
        .enum(['reset', 'restore'])
        .describe(
          "What to do with the stack: 'reset' empties the whole stack, 'restore' undoes " + 'the last stack addition.'
        ),
    }),
  })
);

export const live2dSetParamTool = ToolMeta({ displayKeys: ['id'] })(
  defineTool(async (args) => `${args.id}: ${EXECUTED_CLIENT_SIDE}`, {
    name: 'live2d_set_param',
    description:
      'Write a value directly to a single Cubism parameter on the avatar. Use this for fine-grained ' +
      'control that expression/motion packs cannot express (e.g. tilt the head by a precise angle, ' +
      'open the mouth to an exact fraction, or poke an outfit toggle that has no bundled .exp3.json). ' +
      'Parameter IDs are model-defined — the runtime silences unknown IDs. Prefer live2d_expression ' +
      'for any change that already has a registered .exp3.json, since expressions auto-restore the ' +
      'parameter when stacked expressions are reset.',
    schema: z.object({
      id: z
        .string()
        .describe(
          'The Cubism parameter id to write. Must exist in the loaded model — ' +
            "the loaded model's own `cdi3.json` lists every available id for reference."
        ),
      value: z
        .number()
        .describe(
          "The numeric value to set (clamped to the parameter's min/max range). " +
            'Most Cubism params are normalised 0..1; some are angles in radians — ' +
            'check the loaded .cdi3.json for the model’s own min/max and unit.'
        ),
    }),
  })
);

export const playMotionTool = ToolMeta({ displayKeys: ['group'] })(
  defineTool(async (args) => `${args.group}: ${EXECUTED_CLIENT_SIDE}`, {
    name: 'play_motion',
    description:
      "Trigger a one-shot body motion or short animation bundled with the avatar's model, so the " +
      'avatar actively reacts to the conversation rhythm. Motion group names are model-defined; ' +
      'an unknown group is silently ignored and does not disrupt other animations. Use this when ' +
      'the avatar should make a deliberate gesture (greeting, nod, etc.).',
    schema: z.object({
      group: z
        .string()
        .describe(
          "Model-defined motion group name. Groups are whatever the avatar's own " +
            'bundled animation resources declare — the runtime looks each name up ' +
            'against the model file and silently ignores anything it does not find.'
        ),
    }),
  })
);

/** Every Live2D stage tool, in registration order. */
export const live2dTools: LuckyTool[] = [
  live2dExpressionTool,
  live2dExpressionStackControlTool,
  live2dSetParamTool,
  playMotionTool,
];
