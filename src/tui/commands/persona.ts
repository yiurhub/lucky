import type { BuiltinCommandModule, LocalJSXContext } from "../commands-registry.js";

export const call = async (args: string, context: LocalJSXContext) => {
  const parts = args.trim().split(/\s+/);
  const sub = parts[0];

  if (!sub) {
    // Open persona picker
    const { openPicker } = await import("../picker-store.js");
    openPicker("persona");
    return { type: "skip" };
  }

  if (sub === "list") {
    const { listPersonas } = await import("@/services/persona.js");
    const list = listPersonas();
    const text = list.map((p) => `  ${p.id} — ${p.name}`).join("\n") || "No personas configured";
    return { type: "text", value: text };
  }

  // Switch persona
  const { setActivePersona } = await import("@/services/persona.js");
  setActivePersona(sub);
  context.onPersonaChange?.(sub);
  return { type: "text", value: `Persona switched to: ${sub}` };
};
