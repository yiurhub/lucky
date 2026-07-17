import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "./registry.js";

export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  process.exit(0);
};
