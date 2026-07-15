import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "../commands-registry.js";

export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  const { unwatch } = await import("../hooks/use-split.js");
  unwatch();
  return { type: "text", value: "Monitor closed" };
};
