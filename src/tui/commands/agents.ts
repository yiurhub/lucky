import type { BuiltinCommandModule, LocalJSXContext } from "./registry.js";

export const call = async (args: string, context: LocalJSXContext) => {
  const { openPicker } = await import("../stores/picker-store.js");
  openPicker("agents");
  return { type: "skip" };
};
