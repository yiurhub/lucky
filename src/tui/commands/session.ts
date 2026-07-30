import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "./registry.js";

export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  if (!args) return { type: "text", value: "Usage: /session <id>" };
  const { getSession: gs } = await import("@/services/session/sessions.js");
  if (!gs(args)) {
    const { createSession: cs } = await import("@/services/session/sessions.js");
    await cs(args);
  }
  context.onSwitchSession?.(args);
  return { type: "text", value: `Switched to session: ${args}` };
};
