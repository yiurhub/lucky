import React, { useState, useEffect, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";
import { colors, spacing } from "../design/tokens.js";
import type { InterruptRendererProps, InterruptResolve, ToolApprovalInterrupt } from "./InterruptProvider.js";

// ── OptionList: keyboard-navigable select with focusable custom input ──

interface OptionListProps {
  options: string[];
  onSelect: (value: { selected?: number; custom?: string }) => void;
}

const OptionList: FC<OptionListProps> = ({ options, onSelect }) => {
  const [idx, setIdx] = useState(0);
  const [customText, setCustomText] = useState("");
  const [focus, setFocus] = useState<"options" | "input">("options");

  useInput(
    (char, key) => {
      if (focus === "input") {
        if (key.return) {
          if (customText.trim()) onSelect({ custom: customText.trim() });
          return;
        }
        if (key.escape || (key.upArrow && !customText)) { setFocus("options"); return; }
        if (key.backspace || key.delete) { setCustomText((t) => t.slice(0, -1)); return; }
        if (char && !key.ctrl && !key.meta) { setCustomText((t) => t + char); }
        return;
      }

      // focus === "options"
      if (key.upArrow) { setIdx((i) => Math.max(0, i - 1)); return; }
      if (key.downArrow) {
        if (idx >= options.length - 1) { setFocus("input"); return; }
        setIdx((i) => i + 1);
        return;
      }
      if (key.tab) { setFocus("input"); return; }
      if (key.return) { onSelect({ selected: idx }); return; }
      if (char >= "1" && char <= "9") {
        const n = Number(char) - 1;
        if (n < options.length) { onSelect({ selected: n }); }
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" paddingLeft={1}>
      {options.map((opt, i) => {
        const active = focus === "options" && i === idx;
        return (
          <Box key={i}>
            <Text color={active ? colors.command.active : undefined}>
              [{i + 1}] {active ? `▶ ${opt}` : opt}
            </Text>
          </Box>
        );
      })}
      <Box>
        <Text color={focus === "input" ? colors.command.active : undefined}>
          [{options.length + 1}]{" "}
          {focus === "input" ? `▶ ${customText || "_"}` : "write your own..."}
        </Text>
      </Box>
      <Box marginTop={spacing.sectionGap}>
        <Text dimColor>
          {focus === "input"
            ? "Enter=submit  ↑/Esc=back"
            : "↑↓=navigate  1-9=select"}
        </Text>
      </Box>
    </Box>
  );
};

// ── ToolApprovalView: renders tool_approval interrupt ──

const ToolApprovalView: FC<{
  data: ToolApprovalInterrupt;
  onResolve: (resolve: InterruptResolve) => void;
}> = ({ data, onResolve }) => {
  const [selections, setSelections] = useState<boolean[]>(() =>
    data.approvals.map(() => false),
  );
  const [focusIdx, setFocusIdx] = useState(0);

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
      if (key.upArrow) {
        setFocusIdx((i) => Math.max(0, i - 1));
        return;
      }
      if (key.downArrow) {
        setFocusIdx((i) => Math.min(selections.length - 1, i + 1));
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
      {data.approvals.map((a, i) => {
        const active = i === focusIdx;
        return (
          <Box key={a.toolCallId} flexDirection="column" marginBottom={spacing.sectionGap}>
            <Box>
              <Text color={active ? colors.command.active : undefined} inverse={active}>
                {active ? "▶" : " "} [{i + 1}] {a.toolName}
              </Text>
              <Text> </Text>
              <Text color={colors.risk[a.riskLevel as keyof typeof colors.risk]}>{(a.riskLevel)}</Text>
              <Text> </Text>
              <Text color={selections[i] ? colors.option.selected : undefined}>
                {selections[i] ? "[selected]" : ""}
              </Text>
            </Box>
            <Box marginLeft={4}>
              <Text dimColor>{a.reason.slice(0, 120)}</Text>
            </Box>
          </Box>
        );
      })}
      <Box marginTop={spacing.sectionGap}>
        <Text dimColor>
          y=approve all  n=reject all  1-9=select/deselect  Enter=approve selected
        </Text>
      </Box>
    </Box>
  );
};

// ── InterruptRenderer ──

export const InterruptRenderer: FC<InterruptRendererProps> = ({ data, onResolve, onActiveChange }) => {
  useEffect(() => {
    onActiveChange(true);
    return () => onActiveChange(false);
  }, [onActiveChange]);

  if (data.type === "tool_approval") {
    return (
      <Box flexDirection="column" marginLeft={spacing.messageIndent} marginY={spacing.sectionGap}>
        <Box marginBottom={spacing.sectionGap}>
          <Text bold color={colors.interrupt.header}>
            {"● "}tool_approval
          </Text>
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

  if (data.type === "ask_user") {
    return (
      <Box flexDirection="column" marginLeft={spacing.messageIndent} marginY={spacing.sectionGap}>
        <Box marginBottom={spacing.sectionGap}>
          <Text dimColor>? </Text>
          <MarkdownText text={data.message} />
        </Box>
        <OptionList
          options={data.options}
          onSelect={(value) => onResolve({ type: "ask_user", value })}
        />
      </Box>
    );
  }

  return null;
};
