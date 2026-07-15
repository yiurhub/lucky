import type { BuiltinCommandModule, LocalJSXContext } from "../commands-registry.js";

export const call = async (args: string, context: LocalJSXContext) => {
  const { openPicker } = await import("../picker-store.js");
  openPicker("agents");
  return { type: "skip" };
};
