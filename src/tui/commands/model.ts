import type { LocalJSXContext } from "./registry.js";

/** `/model` - 1:1 with Claude Code's `commands/model/model.tsx`: opens the
 *  ModelPicker, then confirms with CC's exact messages - "Set model to X"
 *  plus " with Y effort" when the picker returned a toggled effort
 *  (handleSelect), or "Kept model as X" on cancel (handleCancel). Fast-mode /
 *  billed-as-extra-usage suffixes are CC infra lucky doesn't have. */
export const call = async (args: string, context: LocalJSXContext) => {
  const { openPickerForResult } = await import("../stores/picker-store.js");
  const res = await openPickerForResult("model");
  if (!res) {
    const { getSession } = await import("@/services/session/sessions.js");
    const s = await getSession(context.sessionId);
    return { type: "text", value: `Kept model as ${s?.config.model ?? "main"}` };
  }
  let msg = `Set model to ${res.display}`;
  if (res.effort) msg += ` with ${res.effort} effort`;
  return { type: "text", value: msg };
};
