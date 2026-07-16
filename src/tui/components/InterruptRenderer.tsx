import React, { useEffect, useCallback, type FC } from "react";
import { readFileSync } from "fs";
import { Box, Text } from "ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";
import { colors, spacing } from "../design/tokens.js";
import { SelectList, PermissionDialog, PermissionOptions, type PermissionOption } from "./primitives/index.js";
import type { InterruptRendererProps, InterruptResolve, ToolApprovalInterrupt } from "./InterruptProvider.js";

/** Compact one-line preview of a tool's args, so the user can see the actual
 *  payload (e.g. the exact shell command) before approving — CC parity with
 *  `renderToolUseMessage`. Empty for `{}` / missing args. */
function argsPreview(args: Record<string, unknown>): string {
  const s = JSON.stringify(args);
  if (!s || s === "{}") return "";
  return s.length > 100 ? `${s.slice(0, 100)}…` : s;
}

/** Clamp a description to at most `maxLines` lines + a width cap, appending an
 *  ellipsis on overflow — CC's `truncateToLines`, so the dim line under a tool
 *  never grows unbounded. */
function truncateToLines(text: string, maxLines: number): string {
  if (!text) return "";
  const lines = text.split(/\r?\n/);
  if (lines.length <= maxLines) return text;
  return `${lines.slice(0, maxLines).join("\n").slice(0, 160)}…`;
}

/** CC-parity approval decision: the renderer emits only the intent
 *  (behavior + option + destination); the backend owns rule generation +
 *  persistence. accept-session defaults to the local layer (CC parity:
 *  "don't ask again" never writes the hand-edited project/user layers). */

/** CC `FallbackPermissionRequest`: a "Tool use" dialog with the rendered tool
 *  input + dim description, then the Yes / Yes-don't-ask-again / No list. The
 *  interrupt resolves to one allow/deny decision for the whole batch
 *  (CC's one-request semantics) — no per-tool toggle. */
const ToolApprovalView: FC<{
  data: ToolApprovalInterrupt;
  onResolve: (resolve: InterruptResolve) => void;
}> = ({ data, onResolve }) => {
  const choose = useCallback(
    (value: string) => {
      if (value === "no") {
        onResolve({ type: "tool_approval", value: { behavior: "deny", option: "reject" } });
        return;
      }
      if (value === "yes-dont-ask-again") {
        // Backend materializes the ruleValue + persists to local (see interruptForApprovals).
        onResolve({ type: "tool_approval", value: { behavior: "allow", option: "accept-session", destination: "localSettings" } });
        return;
      }
      onResolve({ type: "tool_approval", value: { behavior: "allow", option: "accept-once" } });
    },
    [data.approvals, onResolve],
  );

  const options: PermissionOption[] = [
    { value: "yes", label: "Yes", hotkeys: ["y", "Y"] },
    { value: "yes-dont-ask-again", label: "Yes, and don't ask again" },
    { value: "no", label: "No", hotkeys: ["n", "N"] },
  ];

  return (
    <PermissionDialog title="Tool use">
      <Box flexDirection="column" paddingX={1} paddingY={1}>
        {data.approvals.map((a) => {
          const preview = argsPreview(a.args);
          return (
            <Box key={a.toolCallId} flexDirection="column">
              <Text>
                <Text bold>{a.toolName}</Text>
                {preview ? <Text dimColor> ({preview})</Text> : null}
                {" "}
                <Text color={colors.risk[a.riskLevel as keyof typeof colors.risk]}>{a.riskLevel}</Text>
              </Text>
              {a.reason ? <Text dimColor>{truncateToLines(a.reason, 3)}</Text> : null}
            </Box>
          );
        })}
      </Box>
      <PermissionOptions
        options={options}
        prompt="Do you want to proceed?"
        onSelect={choose}
        onCancel={() => onResolve({ type: "tool_approval", value: { behavior: "deny" } })}
      />
    </PermissionDialog>
  );
};

/** CC `ExitPlanModePermissionRequest` (core): a "Plan" dialog rendering the
 *  plan as markdown + the persisted plan path, then an Approve / Reject list.
 *  Approve resolves allow → the `exit_plan_mode` tool then switches the
 *  agent back to execution mode; reject stays in plan mode. */
const ExitPlanModeView: FC<{
  data: ToolApprovalInterrupt;
  onResolve: (resolve: InterruptResolve) => void;
}> = ({ data, onResolve }) => {
  const approval = data.approvals[0];
  const planFile = String(approval.args.planFile ?? "");
  let plan = String(approval.args.plan ?? "");
  try {
    if (planFile) plan = readFileSync(planFile, "utf-8");
  } catch {
    /* fall back to args.plan (already in payload) */
  }

  const options: PermissionOption[] = [
    { value: "approve", label: "Approve plan and start execution", hotkeys: ["y", "Y"] },
    { value: "reject", label: "Reject — stay in plan mode", hotkeys: ["n", "N"] },
  ];

  return (
    <PermissionDialog title="Plan" accent={colors.planMode}>
      {planFile ? <Text dimColor>{planFile}</Text> : null}
      <Box flexDirection="column" marginY={1} paddingX={1}>
        <MarkdownText text={plan} />
      </Box>
      <PermissionOptions
        options={options}
        accent={colors.planMode}
        onSelect={(v) => onResolve({ type: "tool_approval", value: { behavior: v === "approve" ? "allow" : "deny" } })}
        onCancel={() => onResolve({ type: "tool_approval", value: { behavior: "deny" } })}
      />
    </PermissionDialog>
  );
};

/** Renders ask / tool_approval interrupts. `ask` (free-form or picker) renders
 *  the question as a title over the reusable `SelectList`; `tool_approval`
 *  renders the CC `ToolApprovalView`, and `exit_plan_mode` renders the
 *  `ExitPlanModeView` plan-review dialog. */
export const InterruptRenderer: FC<InterruptRendererProps> = ({ data, onResolve, onActiveChange }) => {
  useEffect(() => {
    onActiveChange(true);
    return () => onActiveChange(false);
  }, [onActiveChange]);

  if (data.type === "tool_approval") {
    const isExitPlan = data.approvals.length === 1 && data.approvals[0].toolName === "exit_plan_mode";
    const View = isExitPlan ? ExitPlanModeView : ToolApprovalView;
    return (
      <Box flexDirection="column" marginLeft={spacing.messageIndent}>
        <View data={data} onResolve={onResolve} />
      </Box>
    );
  }

  if (data.type === "ask") {
    return (
      <Box flexDirection="column" marginLeft={spacing.messageIndent} marginY={spacing.sectionGap}>
        {data.message ? (
          <Box marginBottom={spacing.sectionGap}>
            <MarkdownText text={data.message} />
          </Box>
        ) : null}
        <SelectList
          options={data.options}
          onSelect={(value) => onResolve({ type: "ask", value })}
        />
      </Box>
    );
  }

  return null;
};
