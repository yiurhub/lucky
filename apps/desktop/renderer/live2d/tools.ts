import { tool, type StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { activeStage } from '@renderer/live2d/stage';

// Renderer-side tools. Same factory + zod schema as the backend's
// `lcTool` in src/agents/tools.ts — we pull from `@langchain/core/tools`
// (the lightweight core package) instead of the full `langchain` bundle.
//
// Each tool is exported as its own top-level named const. To add a tool:
// add a new `export const xxxTool = tool(...)` and append it to
// LIVE2D_TOOLS below.
//
// The active stage is a module-level singleton in stage.ts (`activeStage`);
// the stage component sets it on mount and clears it on unmount. Tool
// bodies read it directly — no factory wrapper, no thread-through, no
// setter indirection. Tools gracefully no-op if the stage isn't ready
// (race during a model switch).
export const live2d_expression: StructuredToolInterface = tool(
  (input: { name: string; mode?: 'replace' | 'stack' }) => {
    activeStage?.setExpression(input.name, { mode: input.mode });
  },
  {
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
  }
);

export const live2d_expression_stack_control: StructuredToolInterface = tool(
  (input: { action: 'reset' | 'restore' }) => {
    if (input.action === 'reset') activeStage?.resetExpressionStack();
    else activeStage?.restoreLastExpressionStack();
  },
  {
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
  }
);

export const play_motion: StructuredToolInterface = tool(
  (input: { group: string }) => {
    activeStage?.playMotion(input.group);
  },
  {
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
  }
);

export const live2d_set_param: StructuredToolInterface = tool(
  (input: { id: string; value: number }) => {
    activeStage?.setParam(input.id, input.value);
  },
  {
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
  }
);

// The complete set of renderer-side tools. app.tsx binds + serialises them
// into chat requests; the settings Tools tab lists them as the "Live2D"
// group. To add a tool: declare it above and append it here once.
export const LIVE2D_TOOLS: StructuredToolInterface[] = [
  live2d_expression,
  live2d_expression_stack_control,
  live2d_set_param,
  play_motion,
];
