import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "../commands-registry.js";

export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  if (!args) return { type: "text", value: "Usage: /session <id>" };
  const { getSession: gs } = await import("@/services/sessions.js");
  if (!gs(args)) {
    const { createSession: cs } = await import("@/services/sessions.js");
    await cs(args);
  }
  context.onSwitchSession?.(args);
  return { type: "text", value: `Switched to session: ${args}` };
};
