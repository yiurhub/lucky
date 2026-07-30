import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "./registry.js";

/** `/pwd` — Claude Code parity. Prints the process working directory so the
 *  user can confirm where file/shell tools will resolve relative paths.
 *  Safe (read-only, no side effects). */
export const call = async (_args: string, _context: LocalJSXContext): Promise<LocalResult> => {
  return { type: "text", value: process.cwd() };
};