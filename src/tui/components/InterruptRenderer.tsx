import React, { useState, useEffect, type FC } from "react";
import { readFileSync } from "fs";
import { Box, Text, useInput } from "ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";
import { colors, glyphs, spacing } from "../design/tokens.js";
import { useFocusNav } from "../hooks/use-focus-nav.js";
import { OptionRow, SelectList } from "./primitives/index.js";
import type { InterruptRendererProps, InterruptResolve, ToolApprovalInterrupt } from "./InterruptProvider.js";

/** Renders a `tool_approval` interrupt as a multi-select list. Focus movement
 *  is delegated to `useFocusNav` and each row renders through `OptionRow`, so
 *  only the approve/reject/toggle action keys are bespoke here. */
const ToolApprovalView: FC<{
  data: ToolApprovalInterrupt;
  onResolve: (resolve: InterruptResolve) => void;
}> = ({ data, onResolve }) => {
  const [selections, setSelections] = useState<boolean[]>(() => data.approvals.map(() => false));
  const [focusIdx] = useFocusNav(data.approvals.length);

  useInput(
    (char, key) => {
      if (key.return) {
        const hasSelection = selections.some(Boolean);
        onResolve({
          type: "tool_approval",
          value: { approved: true, feedback: hasSelection ? "selected tools" : undefined },
        });
        return;
      }
      if (char === "y" || char === "Y") {
        onResolve({ type: "tool_approval", value: { approved: true } });
        return;
      }
      if (char === "n" || char === "N") {
        onResolve({ type: "tool_approval", value: { approved: false } });
        return;
      }
      if (char >= "1" && char <= "9") {
        const n = Number(char) - 1;
        if (n < selections.length) {
          setSelections((prev) => prev.map((v, i) => (i === n ? !v : v)));
        }
        return;
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" paddingLeft={1}>
      <Box marginBottom={spacing.sectionGap}>
        <Text dimColor>Approve tool calls:</Text>
      </Box>
      {data.approvals.map((a, i) => (
        <Box key={a.toolCallId} flexDirection="column" marginBottom={spacing.sectionGap}>
          <Box>
            <OptionRow label={a.toolName} index={i} active={i === focusIdx} selected={selections[i]} />
            <Text> </Text>
            <Text color={colors.risk[a.riskLevel as keyof typeof colors.risk]}>{a.riskLevel}</Text>
          </Box>
          <Box marginLeft={4}>
            <Text dimColor>{a.reason.slice(0, 120)}</Text>
          </Box>
        </Box>
      ))}
      <Box marginTop={spacing.sectionGap}>
        <Text dimColor>
          y=approve all  n=reject all  1-9=select/deselect  Enter=approve selected
        </Text>
      </Box>
    </Box>
  );
};

/** Renders an `ExitPlanMode` interrupt: plan-file header + mono plan body, then approve/reject.
 *  Treated as the single approval it is (ExitPlanMode is always one tool call) — no multi-select. */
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
  const MAX = 80;
  const lines = plan.split("\n");
  const truncated = lines.length > MAX;
  const shown = truncated ? lines.slice(0, MAX) : lines;

  useInput(
    (char, key) => {
      if (key.return || char === "y" || char === "Y") {
        onResolve({ type: "tool_approval", value: { approved: true } });
        return;
      }
      if (char === "n" || char === "N") {
        onResolve({ type: "tool_approval", value: { approved: false } });
        return;
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" paddingLeft={1}>
      <Box marginBottom={spacing.sectionGap}>
        <Text color={colors.warn}>{`${glyphs.bullet} `}ExitPlanMode</Text>
        <Text dimColor> · {planFile}</Text>
      </Box>
      <Box flexDirection="column" marginLeft={2} marginBottom={spacing.sectionGap}>
        {shown.map((line, i) => (
          <Text key={i}>{line || " "}</Text>
        ))}
        {truncated && (
          <Text dimColor>{`[... ${lines.length - MAX} more lines truncated — read at ${planFile} to view full]`}</Text>
        )}
      </Box>
      <Box>
        <Text dimColor>y=approve  n=reject  Enter=approve</Text>
      </Box>
    </Box>
  );
};

/** Renders ask / tool_approval interrupts. `ask` (free-form or picker) renders
 *  the reusable `SelectList`; `tool_approval` renders `ToolApprovalView`. */
export const InterruptRenderer: FC<InterruptRendererProps> = ({ data, onResolve, onActiveChange }) => {
  useEffect(() => {
    onActiveChange(true);
    return () => onActiveChange(false);
  }, [onActiveChange]);

  if (data.type === "tool_approval") {
    const isExitPlan = data.approvals.length === 1 && data.approvals[0].toolName === "ExitPlanMode";
    if (isExitPlan) {
      return (
        <Box flexDirection="column" marginLeft={spacing.messageIndent} marginY={spacing.sectionGap}>
          <Box marginBottom={spacing.sectionGap}>
            <Text dimColor>The agent wants you to approve a plan. Review:</Text>
          </Box>
          <ExitPlanModeView data={data} onResolve={onResolve} />
        </Box>
      );
    }
    return (
      <Box flexDirection="column" marginLeft={spacing.messageIndent} marginY={spacing.sectionGap}>
        <Box marginBottom={spacing.sectionGap}>
          <Text bold color={colors.warn}>{`${glyphs.bullet} `}tool_approval</Text>
        </Box>
        <Box marginBottom={spacing.sectionGap}>
          <Text dimColor>
            The agent wants to run {data.approvals.length} tool call{data.approvals.length > 1 ? "s" : ""}. Review:
          </Text>
        </Box>
        <ToolApprovalView data={data} onResolve={onResolve} />
      </Box>
    );
  }

  if (data.type === "ask") {
    return (
      <Box flexDirection="column" marginLeft={spacing.messageIndent} marginY={spacing.sectionGap}>
        <Box marginBottom={spacing.sectionGap}>
          <Text dimColor>? </Text>
          <MarkdownText text={data.message} />
        </Box>
        <SelectList
          options={data.options}
          onSelect={(value) => onResolve({ type: "ask", value })}
        />
      </Box>
    );
  }

  return null;
};
