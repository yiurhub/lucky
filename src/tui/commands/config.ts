import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "../commands-registry.js";

export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  const { showConfig } = await import("@/services/config.js");
  await showConfig();
  return { type: "skip" };
};
