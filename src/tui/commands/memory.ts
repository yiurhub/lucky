import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "../commands-registry.js";

export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  const parts = args.trim().split(/\s+/);
  const sub = parts[0];
  const arg = parts.slice(1).join(" ");

  if (!sub) {
    return { type: "text", value: "Usage: /memory search <query> | /memory add <content> | /memory list" };
  }

  const { getActiveProvider } = await import("@/services/providers/memory/provider.js");
  const p = getActiveProvider();
  if (!p) {
    return { type: "text", value: "No memory plugin installed. Run `lucky plugin install <name>`." };
  }

  const kwargs = { sessionId: context.sessionId || "main" };

  if (sub === "search") {
    const { results } = await p.search(kwargs, arg || "");
    const text = results.map((m) => `  [${m.id.slice(0, 8)}] ${m.memory.slice(0, 60)}`).join("\n") || "No results";
    return { type: "text", value: text };
  }

  if (sub === "add") {
    await p.add(kwargs, arg);
    return { type: "text", value: `Memory added: ${arg.slice(0, 60)}` };
  }

  if (sub === "list") {
    const { results } = await p.list(kwargs, 20);
    const text = results.map((m) => `  [${m.id.slice(0, 8)}] ${m.memory.slice(0, 60)}`).join("\n") || "No memory";
    return { type: "text", value: text };
  }

  return { type: "text", value: "Usage: /memory search <query> | /memory add <content> | /memory list" };
};
