import type { BuiltinCommandModule, LocalJSXContext } from "../commands-registry.js";

export const call = async (args: string, context: LocalJSXContext) => {
  const { setStatsOpen } = await import("../picker-store.js");
  setStatsOpen(true);
  return { type: "skip" };
};
