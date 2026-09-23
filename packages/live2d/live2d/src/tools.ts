import { defineTool, ToolMeta, type LuckyTool } from '@lucky/tools'
import type { StageController } from './stage-types.js'

// The Live2D tools — one const per tool, each carrying its own declaration
// (name / description / argument schema / card hint) and its own body. The host
// registers these through the dsh tool registry, the only exposure path, and
// builds each row from the same consts; this window runs the same body against
// the stage when the chat SSE forwards a call. Nothing is declared or pushed
// from here.
//
// The stage is reached through the module-local handle below rather than by
// reading the stage module's own, so the host — which has no stage, no PIXI and
// no DOM — compiles this file on its own. There the handle stays null: the body
// is a no-op that returns the stub text the model reads.

/** The stage the tool bodies drive; null while no stage is mounted. */
let stage: StageController | null = null

/** Attach the stage, null when it unmounts. The stage module calls this where
 *  it sets its own handle. */
export function attachStage(next: StageController | null): void {
  stage = next
}

/** Result the model reads back — the renderer owns the actual stage work. */
const EXECUTED_CLIENT_SIDE = 'executed client-side by the Live2D renderer'

export const live2d_expression = ToolMeta({ displayKeys: ['name'] })(
  defineTool(
    (args) => {
      // dsh's parameter DSL carries `enum` as a validation constraint, not as a
      // literal type: the value is checked against the two modes before the
      // body runs, and anything else falls back to the declared default.
      stage?.setExpression(args.name, { mode: args.mode === 'stack' ? 'stack' : 'replace' })
      return Promise.resolve(`${args.name}: ${EXECUTED_CLIENT_SIDE}`)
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
        '(Add / Multiply / Overwrite). Call `live2d_expression_stack_control` to clear the stack.',
      parameters: {
        name: {
          type: 'string',
          required: true,
          description:
            "The expression name to switch to. Must be one of the avatar's registered " +
            'expressions (any category in the persona’s expression registry).',
        },
        mode: {
          type: 'string',
          enum: ['replace', 'stack'],
          default: 'replace',
          description:
            '`replace` (default): swap to the named expression, fading out the previous one. ' +
            '`stack`: add on top of the current expression(s) without fading them out — ' +
            'useful for additive looks that should coexist.',
        },
      },
    },
  ),
)

export const live2d_expression_stack_control = ToolMeta({ displayKeys: ['action'] })(
  defineTool(
    (args) => {
      if (args.action === 'reset') stage?.resetExpressionStack()
      else stage?.restoreLastExpressionStack()
      return Promise.resolve(`${args.action}: ${EXECUTED_CLIENT_SIDE}`)
    },
    {
      name: 'live2d_expression_stack_control',
      description:
        "Manipulate the live2d expression stack. action='reset' clears every previously " +
        'stacked expression and returns the avatar to its default parameters. ' +
        "action='restore' undoes the most recent `mode='stack'` call — removes the expression " +
        'added last while keeping everything it was stacked on. No-op when there’s nothing ' +
        'to undo or reset.',
      parameters: {
        action: {
          type: 'string',
          enum: ['reset', 'restore'],
          required: true,
          description:
            "What to do with the stack: 'reset' empties the whole stack, 'restore' undoes " + 'the last stack addition.',
        },
      },
    },
  ),
)

export const live2d_set_param = ToolMeta({ displayKeys: ['id'] })(
  defineTool(
    (args) => {
      if (Number.isFinite(args.value)) stage?.setParam(args.id, args.value)
      return Promise.resolve(`${args.id}: ${EXECUTED_CLIENT_SIDE}`)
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
      parameters: {
        id: {
          type: 'string',
          required: true,
          description:
            'The Cubism parameter id to write. Must exist in the loaded model — ' +
            "the loaded model's own `cdi3.json` lists every available id for reference.",
        },
        value: {
          type: 'number',
          required: true,
          description:
            "The numeric value to set (clamped to the parameter's min/max range). " +
            'Most Cubism params are normalised 0..1; some are angles in radians — ' +
            'check the loaded .cdi3.json for the model’s own min/max and unit.',
        },
      },
    },
  ),
)

export const play_motion = ToolMeta({ displayKeys: ['group'] })(
  defineTool(
    (args) => {
      stage?.playMotion(args.group)
      return Promise.resolve(`${args.group}: ${EXECUTED_CLIENT_SIDE}`)
    },
    {
      name: 'play_motion',
      description:
        "Trigger a one-shot body motion or short animation bundled with the avatar's model, so the " +
        'avatar actively reacts to the conversation rhythm. Motion group names are model-defined; ' +
        'an unknown group is silently ignored and does not disrupt other animations. Use this when ' +
        'the avatar should make a deliberate gesture (greeting, nod, etc.).',
      parameters: {
        group: {
          type: 'string',
          required: true,
          description:
            "Model-defined motion group name. Groups are whatever the avatar's own " +
            'bundled animation resources declare — the runtime looks each name up ' +
            'against the model file and silently ignores anything it does not find.',
        },
      },
    },
  ),
)

/** Every Live2D tool, in declaration order. The host registers each one; this
 *  window's `client-tool:<name>` dispatcher looks the forwarded call up here. */
export const LIVE2D_TOOLS: LuckyTool[] = [
  live2d_expression,
  live2d_expression_stack_control,
  live2d_set_param,
  play_motion,
]
