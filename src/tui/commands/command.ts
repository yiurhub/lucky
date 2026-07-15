import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "../commands-registry.js";

export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  const parts = args.trim().split(/\s+/);
  if (!parts[0] || !parts.slice(1).join(" ")) {
    return { type: "text", value: "Usage: /command <agentName> <message...>" };
  }
  const { queueCommand } = await import("@/agents/registry.js");
  const ok = queueCommand(parts[0], parts.slice(1).join(" "));
  return { type: "text", value: ok ? `Queued command for "${parts[0]}"` : `No agent named "${parts[0]}"` };
};
