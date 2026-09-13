import { activeStage } from '@renderer/live2d/stage';

// Local bodies for the Live2D stage tools. The model-facing declarations
// (name / description / JSON Schema) live in the backend's tool module
// (`src/tools/live2d/live2d.tool.ts`) and reach the agent through the dsh
// tool registry; the pet window gets the forwarded call on the chat SSE and
// runs the matching body here. Arguments arrive as untrusted model output,
// so every body type-checks the fields it reads before touching the stage —
// an unknown expression / motion / parameter name is dropped by the stage
// itself, not a reason to reject the call.
/** One stage tool's local body, keyed by the name the backend registered. */
export interface ClientTool {
  name: string;
  invoke(input: unknown): void;
}

/** Model arguments as an object; a non-object payload reads as empty. */
function fieldsOf(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
}

export const live2d_expression: ClientTool = {
  name: 'live2d_expression',
  invoke(input: unknown) {
    const a = fieldsOf(input);
    if (typeof a.name !== 'string') return;
    // Absent / unknown mode reads as the schema default.
    activeStage?.setExpression(a.name, { mode: a.mode === 'stack' ? 'stack' : 'replace' });
  },
};

export const live2d_expression_stack_control: ClientTool = {
  name: 'live2d_expression_stack_control',
  invoke(input: unknown) {
    const { action } = fieldsOf(input);
    if (action === 'reset') activeStage?.resetExpressionStack();
    else if (action === 'restore') activeStage?.restoreLastExpressionStack();
  },
};

export const live2d_set_param: ClientTool = {
  name: 'live2d_set_param',
  invoke(input: unknown) {
    const { id, value } = fieldsOf(input);
    if (typeof id !== 'string' || typeof value !== 'number' || !Number.isFinite(value)) return;
    activeStage?.setParam(id, value);
  },
};

export const play_motion: ClientTool = {
  name: 'play_motion',
  invoke(input: unknown) {
    const { group } = fieldsOf(input);
    if (typeof group !== 'string') return;
    activeStage?.playMotion(group);
  },
};

// The complete set of stage tools. app.tsx binds the `client-tool:<name>`
// dispatcher to this array; the console's Tools tab lists the same tools from
// the backend registry. To add one: declare it in the backend's live2d tool
// module and append its local body here once.
export const LIVE2D_TOOLS: ClientTool[] = [
  live2d_expression,
  live2d_expression_stack_control,
  live2d_set_param,
  play_motion,
];
