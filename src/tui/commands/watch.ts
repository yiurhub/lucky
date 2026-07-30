import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "./registry.js";

export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  const { unwatch, watch } = await import("../hooks/use-split.js");
  if (!args) {
    unwatch();
    return { type: "text", value: "Monitor closed" };
  }
  const { getAgent } = await import("@/agents/core/registry.js");
  if (!getAgent(args)) return { type: "text", value: `No agent "${args}". /agents to list.` };
  watch(args);
  return { type: "text", value: `Watching @${args}` };
};
