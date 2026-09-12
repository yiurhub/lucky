import { z, type ZodType } from 'zod';
import { activeStage } from '@renderer/live2d/stage';

// Renderer-side tools. Each member is declared locally: `name` / `description`
// / `schema` ride the chat request as JSON Schema for the model, and `invoke`
// runs in this process when the SSE dispatcher sees a `client-tool:<name>`.
//
// Each tool is exported as its own top-level named const. To add a tool:
// add a new `export const xxxTool: ClientTool = {…}` and append it to
// LIVE2D_TOOLS below.
//
// The active stage is a module-level singleton in stage.ts (`activeStage`);
// the stage component sets it on mount and clears it on unmount. Tool
// bodies read it directly — no factory wrapper, no thread-through, no
// setter indirection. Tools gracefully no-op if the stage isn't ready
// (race during a model switch).
/** One renderer-side tool: the model-facing declaration plus the local body the
 *  SSE dispatcher invokes. Arguments arrive as untrusted model output, so every
 *  body validates them through `schema` before use. */
export interface ClientTool {
  name: string;
  description: string;
  schema: ZodType;
  invoke(input: unknown): void;
}

export const live2d_expression: ClientTool = {
  name: 'live2d_expression',
  description:
    "Switch the avatar's facial expression to convey the current conversational tone " +
    '(happy, surprised, shy, sleepy, etc.). The default `mode=replace` makes the new ' +
    'expression take over (the previous one fades out). Set `mode=stack` to add the new ' +
    'expression on top of whatever is currently playing without fading the old one out — ' +
    'use this for additive looks that should coexist (e.g. hide the left ponytail AND the ' +
    'right ponytail). Stacked expressions accumulate per the model file Blend rules ' +
    '(Add / Multiply / Overwrite). Call `live2d_expression_reset_stack` to clear the stack.',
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
  invoke(input: { name: string; mode?: 'replace' | 'stack' }) {
    live2d_expression.schema.parse(input);
    activeStage?.setExpression(input.name, { mode: input.mode });
  },
};

export const live2d_expression_stack_control: ClientTool = {
  name: 'live2d_expression_stack_control',
  description:
    "Manipulate the live2d expression stack. action='reset' clears every previously " +
    'stacked expression and returns the avatar to its default parameters. ' +
    "action='restore' undoes the most recent `mode='stack'` call — removes the expression " +
    "added last while keeping everything it was stacked on. No-op when there's nothing " +
    'to undo or reset.',
  schema: z.object({
    action: z
      .enum(['reset', 'restore'])
      .describe(
        "What to do with the stack: 'reset' empties the whole stack, 'restore' undoes " + 'the last stack addition.'
      ),
  }),
  invoke(input: { action: 'reset' | 'restore' }) {
    live2d_expression_stack_control.schema.parse(input);
    if (input.action === 'reset') activeStage?.resetExpressionStack();
    else activeStage?.restoreLastExpressionStack();
  },
};

export const play_motion: ClientTool = {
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
  invoke(input: { group: string }) {
    play_motion.schema.parse(input);
    activeStage?.playMotion(input.group);
  },
};

export const live2d_set_param: ClientTool = {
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
  invoke(input: { id: string; value: number }) {
    live2d_set_param.schema.parse(input);
    activeStage?.setParam(input.id, input.value);
  },
};

// The complete set of renderer-side tools. app.tsx binds + serialises them
// into chat requests; the settings Tools tab lists them as the "Live2D"
// group. To add a tool: declare it above and append it here once.
export const LIVE2D_TOOLS: ClientTool[] = [
  live2d_expression,
  live2d_expression_stack_control,
  live2d_set_param,
  play_motion,
];
