/** Normalize the two shapes Provider frontends send for a tool spec —
 *  OpenAI-compatible (`function: { name, description, parameters }`) and
 *  Anthropic-compatible (top-level `name`, `description`, `input_schema`)
 *  — into one canonical `{ name, description, schema }` triple.
 *
 *  `function`-keyed fields win when both are present (matches both
 *  LangChain's ChatOpenAI tool-binding output and the live2d renderer's
 *  primary shape). Throws when neither shape supplies a name — silently
 *  forwarding a tool without a name would surface as a confusing 400
 *  from the provider mid-conversation. */

import { z } from "zod";

export interface ToolMetaInput {
  type?: string;
  function?: { name?: string; description?: string; parameters?: unknown };
  name?: string;
  description?: string;
  input_schema?: unknown;
}

export interface ToolMeta {
  name: string;
  description: string;
  // `any` is required: LangChain's tool() factory accepts either a zod
  // schema or a JSON schema (typescript can't pick the right one at the
  // extraction seam — the dispatch happens inside lcTool).
  schema: any;
}

export function extractToolMeta(def: ToolMetaInput): ToolMeta {
  const name = def.function?.name ?? def.name;
  if (!name) throw new Error("wrapAsPassthrough: tool name is required");
  const description = def.function?.description ?? def.description ?? "";
  const schema = def.function?.parameters ?? def.input_schema ?? z.any();
  return { name, description, schema };
}
