import type { BuiltinCommandModule, LocalJSXContext } from "../commands-registry.js";

export const call = async (args: string, context: LocalJSXContext) => {
  const { setUsageOpen } = await import("../picker-store.js");
  setUsageOpen(true);
  return { type: "skip" };
};
