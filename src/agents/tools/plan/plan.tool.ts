// Plan-mode tools (Claude Code parity). enter_plan_mode just flips the agent
// mode; exit_plan_mode is intercepted by name in the agent loop (it persists
// the plan to disk + parks for approval). The body never runs directly — the
// throw keeps a stray invoke honest if the interception is ever bypassed.
import { z } from "zod";
import { lcTool, ToolMeta } from "@/agents/core/tool.js";
import { setMode } from "@/agents/core/mode-store.js";

export const enterPlanModeTool = ToolMeta({ displayKeys: [], riskLevel: "low" })(
  lcTool(
    async (_args: Record<string, never>, _config?: any) => {
      setMode("plan");
      return [
        "Switched to PLAN mode.",
        "Tools are now read-only (read/find/web_search/skill/ask).",
        "Use your next turn to produce a concrete step-by-step plan as your text response.",
        "When the plan is ready, call exit_plan_mode with the plan text to persist it to disk and request user approval.",
      ].join("\n");
    },
    {
      name: "enter_plan_mode",
      description:
        "Enter plan mode (Claude Code parity). Tool set is restricted to read-only operations; " +
        "use your next turn to produce a concrete step-by-step plan as text. Call exit_plan_mode " +
        "with the plan text to persist it and request user approval. Returns a short reminder of " +
        "the rules; the actual mode switch is applied before the next callModel turn.",
      schema: z.object({}),
    },
  ),
);

export const exitPlanModeTool = ToolMeta({ displayKeys: ["plan"], riskLevel: "medium" })(
  lcTool(
    async () => {
      // Intercepted by name in the agent loop's executeTools: the loop writes the
      // plan file, parks for approval, and flips mode on allow. This body is
      // never reached — a throw keeps a stray direct invoke honest instead of
      // silently no-op'ing if the interception is ever bypassed.
      throw new Error("exit_plan_mode is intercepted by the agent loop and must not be invoked directly.");
    },
    {
      name: "exit_plan_mode",
      description:
        "Exit plan mode and present the plan to the user for approval (Claude Code parity). " +
        "Pass the complete plan as `plan`; it is persisted to " +
        "~/.lucky/sessions/<sessionId>/plan-<timestamp>.md and the user is prompted to approve " +
        "or reject. On approval the agent mode switches to `default` so you can implement the plan. " +
        "On rejection you stay in plan mode and may revise.",
      schema: z.object({
        plan: z.string().describe("The complete plan text the user should review."),
      }),
    },
  ),
);