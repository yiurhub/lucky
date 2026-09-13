// Live2D stage tools — host-side registration. The model-facing declarations
// live in `./decls.ts`, shared by import with the pet renderer; the bodies
// below only report that the renderer ran the call, since the stage lives in
// that window. `@lucky/dsh-tools` projects this array into ctx.tools.
import { defineTool, ToolMeta, type LuckyTool } from '../core.js';
import { live2dDecls, type StageToolDecl } from './decls.js';

/** Result the model reads back — the pet renderer owns the actual stage work. */
const EXECUTED_CLIENT_SIDE = 'executed client-side by the Live2D renderer';

/** Host-side tool for one declaration: identity and card hint come from the
 *  shared declaration, the body is the stub above. */
function hostTool(name: string, d: StageToolDecl): LuckyTool {
  return ToolMeta({ displayKeys: d.displayKeys })(
    defineTool(async (args: any) => `${args[d.displayKeys[0]]}: ${EXECUTED_CLIENT_SIDE}`, {
      name,
      description: d.description,
      schema: d.schema,
    })
  );
}

/** Every Live2D stage tool, in declaration order. */
export const live2dTools: LuckyTool[] = Object.entries(live2dDecls).map(([name, d]) => hostTool(name, d));
