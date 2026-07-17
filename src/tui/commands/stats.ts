import type { BuiltinCommandModule, LocalJSXContext } from "./registry.js";

export const call = async (args: string, context: LocalJSXContext) => {
  const { setStatsOpen } = await import("../stores/picker-store.js");
  setStatsOpen(true);
  return { type: "skip" };
};
