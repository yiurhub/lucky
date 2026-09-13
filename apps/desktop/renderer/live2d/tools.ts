import type { z } from 'zod';
import { live2dDecls, type StageToolName } from '@server-tools/live2d/decls';
import { activeStage } from '@renderer/live2d/stage';

// Local bodies for the Live2D stage tools. The declarations (name /
// description / argument schema) are the backend's own module, imported here
// through the @server-tools alias — one source, two consumers: the dsh tool
// registry projects them for the model, and this window runs the body when the
// chat SSE forwards the call. Nothing is declared or pushed from here; the
// registry is the only exposure path.
/** One stage tool's local body, keyed by the name the backend registered. */
export interface ClientTool {
  name: string;
  invoke(input: unknown): void;
}

/** Bodies keyed by the declared name, each reading the args its own declared
 *  schema parsed — a declaration rename fails to compile here instead of
 *  silently orphaning a body. */
const BODIES: { [K in StageToolName]: (a: z.infer<(typeof live2dDecls)[K]['schema']>) => void } = {
  live2d_expression: (a) => {
    activeStage?.setExpression(a.name, { mode: a.mode });
  },
  live2d_expression_stack_control: (a) => {
    if (a.action === 'reset') activeStage?.resetExpressionStack();
    else activeStage?.restoreLastExpressionStack();
  },
  live2d_set_param: (a) => {
    if (Number.isFinite(a.value)) activeStage?.setParam(a.id, a.value);
  },
  play_motion: (a) => {
    activeStage?.playMotion(a.group);
  },
};

/** Validate the forwarded args with the declaration's own schema (defaults
 *  filled) and run the matching body. */
function runStageTool<K extends StageToolName>(name: K, input: unknown): void {
  const parsed = live2dDecls[name].schema.safeParse(input);
  if (parsed.success) BODIES[name](parsed.data);
}

/** Every stage tool, in declaration order. app.tsx binds the
 *  `client-tool:<name>` dispatcher to this array; the console's Tools tab
 *  lists the same tools from the backend registry. */
export const LIVE2D_TOOLS: ClientTool[] = (Object.keys(live2dDecls) as StageToolName[]).map((name) => ({
  name,
  invoke: (input: unknown) => runStageTool(name, input),
}));
