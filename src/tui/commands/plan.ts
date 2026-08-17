import type { LocalResult, LocalJSXContext } from "./registry.js";
import { getModeSnapshot, setMode } from "@/tui/stores/mode-store.js";
import { getPlan, getPlanFilePath } from "@/utils/plans.js";
import { editFileInEditor } from "@/utils/editor.js";

/** `/plan` — CC `commands/plan/plan.tsx` parity.
 *  - Not in plan mode → enter it. A description arg (≠ "open") kicks off a
 *    planning turn immediately, run in the just-entered plan mode (CC
 *    `onDone("Enabled plan mode", { shouldQuery: true })` → lucky `query`).
 *  - In plan mode, no plan on disk → "Already in plan mode. No plan written yet."
 *  - In plan mode with a plan → print it + its path; `open` opens it in
 *    $EDITOR. */
export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  const sid = context.sessionId;
  if (getModeSnapshot() !== "plan") {
    setMode("plan");
    const description = args.trim();
    if (description && description !== "open") {
      return { type: "query", value: description };
    }
    return { type: "text", value: "Enabled plan mode" };
  }
  const planPath = getPlanFilePath(sid);
  const plan = await getPlan(sid);
  if (!plan) {
    return { type: "text", value: "Already in plan mode. No plan written yet." };
  }
  const argList = args.trim().split(/\s+/);
  if (argList[0] === "open") {
    const result = await editFileInEditor(planPath);
    return result.error
      ? { type: "text", value: `Failed to open plan in editor: ${result.error}` }
      : { type: "text", value: `Opened plan in editor: ${planPath}` };
  }
  return { type: "text", value: `Current Plan\n${planPath}\n\n${plan}` };
};
