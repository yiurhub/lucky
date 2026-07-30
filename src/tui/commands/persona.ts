import type { BuiltinCommandModule, LocalJSXContext } from "./registry.js";

export const call = async (args: string, context: LocalJSXContext) => {
  const parts = args.trim().split(/\s+/);
  const sub = parts[0];

  if (!sub) {
    // Open persona picker
    const { openPicker } = await import("../stores/picker-store.js");
    openPicker("persona");
    return { type: "skip" };
  }

  if (sub === "list") {
    const { listPersonas } = await import("@/services/persona/persona.js");
    const list = await listPersonas();
    const text = list.map((p: { id: string; name: string }) => `  ${p.id} — ${p.name}`).join("\n") || "No personas configured";
    return { type: "text", value: text };
  }

  // Switch persona
  const { setActivePersona } = await import("@/services/persona/persona.js");
  await setActivePersona(sub);
  context.onPersonaChange?.(sub);
  return { type: "text", value: `Persona switched to: ${sub}` };
};
