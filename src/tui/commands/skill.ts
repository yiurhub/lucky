import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "./registry.js";

export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  const parts = args.trim().split(/\s+/);
  const sub = parts[0];

  if (!sub) {
    const { openPicker } = await import("../stores/picker-store.js");
    openPicker("skill");
    return { type: "skip" };
  }

  if (sub === "list") {
    const { list } = await import("@/services/skills/skill.js");
    const skills = await list();
    const text = skills.map((s) => `  ${s.name} — ${s.description}`).join("\n") || "No skills installed";
    return { type: "text", value: text };
  }

  if (sub === "info" && parts[1]) {
    const { get } = await import("@/services/skills/skill.js");
    const s = await get(parts[1]);
    if (!s) return { type: "text", value: `Skill "${parts[1]}" not found` };
    return { type: "text", value: `${s.name}\n  ${s.description}\n  origin: ${s.origin}\n  path: ${s.path}` };
  }

  return { type: "text", value: "Usage: /skill list | /skill info <name>" };
};
