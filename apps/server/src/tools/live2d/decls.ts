// Live2D stage tool declarations — the single source of the model-facing name,
// description, argument schema and card label. Two consumers import this file:
// the host-side tool module (`./live2d.tool.js`), which the dsh tool registry
// projects, and the pet renderer, which runs the actual stage work. The
// registry is the only exposure path — the desktop executes the calls it
// forwards and never declares or pushes a catalog of its own.
//
// Nothing here may import server-only code (config, logger, dsh): the desktop
// bundles this module.
import { z } from 'zod';

/** One stage tool as both consumers read it. */
export interface StageToolDecl {
  description: string;
  /** Argument shape the model fills; the renderer validates the forwarded
   *  call against this same schema. */
  schema: z.ZodTypeAny;
  /** Arg keys the pending-call card labels a call with — the first one also
   *  names the value the host-side stub result reports. */
  displayKeys: string[];
}

/** Every stage tool, keyed by the name the model calls it by. */
export const live2dDecls = {
  live2d_expression: {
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
    displayKeys: ['name'],
  },

  live2d_expression_stack_control: {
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
    displayKeys: ['action'],
  },

  live2d_set_param: {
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
    displayKeys: ['id'],
  },

  play_motion: {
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
    displayKeys: ['group'],
  },
} satisfies Record<string, StageToolDecl>;

/** The declared tool names, as a union the renderer keys its bodies by. */
export type StageToolName = keyof typeof live2dDecls;
