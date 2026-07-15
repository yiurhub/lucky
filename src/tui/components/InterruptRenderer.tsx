import React, { useState, useEffect, type FC } from "react";
import { readFileSync } from "fs";
import { Box, Text, useInput } from "ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";
import { colors, glyphs, spacing, border } from "../design/tokens.js";
import { useFocusNav } from "../hooks/use-focus-nav.js";
import { OptionRow, SelectList } from "./primitives/index.js";
import type { InterruptRendererProps, InterruptResolve, ToolApprovalInterrupt } from "./InterruptProvider.js";

/** Compact one-line preview of a tool's args, so the user can see the actual
 *  payload (e.g. the exact shell command) before approving — same parity as
 *  the OS approval window. Empty for `{}` / missing args. */
function argsPreview(args: Record<string, unknown>): string {
  const s = JSON.stringify(args);
  if (!s || s === "{}") return "";
  return s.length > 100 ? `${s.slice(0, 100)}…` : s;
}

/** Generate a permission rule pattern for don't-ask-again. Shell-matcher style:
 *  - `bash(*)` for any bash command
 *  - `write(path:/tmp/*)` for writes to /tmp
 *  - `Tool(toolName)` for generic tool matching
 */
function generateRulePattern(toolName: string, args: Record<string, unknown>): string {
  if (toolName === "bash") return "bash(*)";
  if (toolName === "write") {
    const path = typeof args?.path === "string" ? args.path : "*";
    return `write(path:${path}*)`;
  }
  if (toolName === "read") {
    const path = typeof args?.path === "string" ? args.path : "*";
    return `read(path:${path}*)`;
  }
  return `${toolName}(*)`;
}

/** Save a permission rule to the project-level config. */
async function savePermissionRule(pattern: string): Promise<void> {
  const { loadConfig, writeConfig } = await import("@/config/index.js");
  const cfg = loadConfig();
  if (!cfg.permissions) cfg.permissions = { session: [], project: [], user: [], local: [], policy: [] };
  cfg.permissions.project.push({ pattern, decision: "allow" as const, createdAt: Date.now() });
  writeConfig(cfg);
}

/** Claude Code-aligned 3-option approval card. Top-rounded permission border,
 *  keyboard-driven (1 = Yes, 2 = Yes + don't-ask-again, 3 = No). */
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
      // Option 1: Yes (approve this time)
      if (char === "1" || char === "y" || char === "Y") {
        onResolve({ type: "tool_approval", value: { approved: true } });
        return;
      }
      // Option 2: Yes + don't-ask-again (approve and save rule)
      if (char === "2") {
        const a = data.approvals[0];
        if (a) {
          const pattern = generateRulePattern(a.toolName, a.args);
          void savePermissionRule(pattern).catch(() => {/* ignore save errors */});
        }
        onResolve({ type: "tool_approval", value: { approved: true, feedback: "rule saved" } });
        return;
      }
      // Option 3: No (reject)
      if (char === "3" || char === "n" || char === "N") {
        onResolve({ type: "tool_approval", value: { approved: false } });
        return;
      }
      // Toggle selections
      if (char >= "4" && char <= "9") {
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
          {argsPreview(a.args) && (
            <Box marginLeft={4}>
              <Text dimColor>{argsPreview(a.args)}</Text>
            </Box>
          )}
        </Box>
      ))}
      <Box marginTop={spacing.sectionGap}>
        <Box flexDirection="column" borderStyle="round" borderColor={colors.info} borderLeft={false} borderRight={false} borderBottom={false} paddingX={1}>
          <Text color={colors.ok}>1</Text>
          <Text>. Yes </Text>
          <Text color={colors.ok}>2</Text>
          <Text>. Yes + don't ask again </Text>
          <Text color={colors.err}>3</Text>
          <Text>. No</Text>
        </Box>
      </Box>
    </Box>
  );
};

/** Renders an `exit_plan_mode` interrupt as a single, Claude-Code-style
 *  plan-review surface: the plan body rendered as markdown (so headings and
 *  emphasis read as written, not as raw `##`/`**`) followed by one clear
 *  accept/reject affordance. exit_plan_mode is always one tool call, so there
 *  is no multi-select list. */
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

  useInput(
    (char, key) => {
      if (key.return || char === "1" || char === "y" || char === "Y") {
        onResolve({ type: "tool_approval", value: { approved: true } });
        return;
      }
      if (char === "2" || char === "n" || char === "N") {
        onResolve({ type: "tool_approval", value: { approved: false } });
        return;
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" marginLeft={spacing.messageIndent} marginY={spacing.sectionGap}>
      <Box marginBottom={spacing.sectionGap}>
        <Text color={colors.brand} bold>{`${glyphs.bullet} `}Plan ready — review before executing</Text>
      </Box>
      <Box flexDirection="column" marginBottom={spacing.sectionGap} borderStyle="single" paddingX={1}>
        <MarkdownText text={plan} />
      </Box>
      <Box flexDirection="column" borderStyle="round" borderColor={colors.info} borderLeft={false} borderRight={false} borderBottom={false} paddingX={1}>
        <Text color={colors.ok}>1</Text>
        <Text>. Approve (y/Enter) </Text>
        <Text color={colors.err}>2</Text>
        <Text>. Reject (n)</Text>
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
    const isExitPlan = data.approvals.length === 1 && data.approvals[0].toolName === "exit_plan_mode";
    if (isExitPlan) {
      return <ExitPlanModeView data={data} onResolve={onResolve} />;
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
