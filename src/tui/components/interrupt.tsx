import React, { useState, useEffect, useContext, createContext, useCallback, useMemo, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { MarkdownText } from "@assistant-ui/react-ink-markdown";

// ── Generic interrupt types ──

export type InterruptData = AskUserInterrupt | ToolApprovalInterrupt;

export interface AskUserInterrupt {
  type: "ask_user";
  message: string;
  options: string[];
  allowCustom: boolean;
}

export interface ToolApprovalInterrupt {
  type: "tool_approval";
  approvals: Array<{
    toolCallId: string;
    toolName: string;
    args: Record<string, unknown>;
    riskLevel: "low" | "medium" | "high";
    reason: string;
  }>;
}

export type AskUserResolve = { selected?: number; custom?: string };
export type ToolApprovalResolve = { approved: boolean; feedback?: string };

export type InterruptResolve =
  | { type: "ask_user"; value: AskUserResolve }
  | { type: "tool_approval"; value: ToolApprovalResolve };

// ── Context: split by concern ──

interface InterruptActions {
  onResolve: (resolve: InterruptResolve) => void;
  resolvedIds: ReadonlySet<string>;
  /** toolCallId → user-visible label of the choice (e.g. "Option A", "custom text") */
  resolvedLabels: ReadonlyMap<string, string>;
  markResolved: (toolCallId: string, label: string) => void;
}

interface InterruptActiveState {
  isActive: boolean;
  setActive: (v: boolean) => void;
}

const InterruptActionsCtx = createContext<InterruptActions | null>(null);
const InterruptActiveCtx = createContext<InterruptActiveState | null>(null);

export const InterruptProvider: FC<{
  onResolve: (resolve: InterruptResolve) => void;
  children: React.ReactNode;
}> = ({ onResolve, children }) => {
  const [isActive, setIsActive] = useState(false);
  const [resolvedSet, setResolvedSet] = useState<Set<string>>(new Set());
  const [resolvedLabelsMap, setResolvedLabelsMap] = useState<Map<string, string>>(new Map());

  const setActive = useCallback((v: boolean) => setIsActive(v), []);
  const markResolved = useCallback((id: string, label: string) => {
    setResolvedSet((prev) => new Set(prev).add(id));
    setResolvedLabelsMap((prev) => new Map(prev).set(id, label));
  }, []);

  const actions = useMemo<InterruptActions>(
    () => ({ onResolve, resolvedIds: resolvedSet, resolvedLabels: resolvedLabelsMap, markResolved }),
    [onResolve, resolvedSet, resolvedLabelsMap, markResolved],
  );

  const activeState = useMemo<InterruptActiveState>(
    () => ({ isActive, setActive }),
    [isActive, setActive],
  );

  return (
    <InterruptActionsCtx.Provider value={actions}>
      <InterruptActiveCtx.Provider value={activeState}>
        {children}
      </InterruptActiveCtx.Provider>
    </InterruptActionsCtx.Provider>
  );
};

// ── Hooks ──

export function useInterruptActions(): InterruptActions {
  const ctx = useContext(InterruptActionsCtx);
  if (!ctx) throw new Error("useInterruptActions must be used within InterruptProvider");
  return ctx;
}

export function useInterruptActive(): boolean {
  const state = useContext(InterruptActiveCtx);
  if (!state) throw new Error("useInterruptActive must be used within InterruptProvider");
  return state.isActive;
}

export function useSetInterruptActive(): (v: boolean) => void {
  const state = useContext(InterruptActiveCtx);
  if (!state) throw new Error("useSetInterruptActive must be used within InterruptProvider");
  return state.setActive;
}

// ── OptionList: keyboard-navigable select with focusable custom input ──

interface OptionListProps {
  options: string[];
  allowCustom: boolean;
  onSelect: (value: AskUserResolve) => void;
}

const OptionList: FC<OptionListProps> = ({ options, allowCustom, onSelect }) => {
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
            <Text color={active ? "cyan" : "white"} inverse={active}>
              {active ? "▶" : " "} [{i + 1}] {opt}
            </Text>
          </Box>
        );
      })}
      <Box>
        <Text color={focus === "input" ? "cyan" : "dim"} inverse={focus === "input"}>
          {focus === "input" ? "▶" : " "} [{options.length + 1}]{" "}
          {focus === "input" ? customText || "_" : "write your own..."}
        </Text>
      </Box>
      <Box marginTop={1}>
        <Text dimColor>
          {focus === "input"
            ? "Enter=submit  ↑/Esc=back"
            : "↑↓=navigate  1-9=quick  Enter=confirm"}
        </Text>
      </Box>
    </Box>
  );
};

// ── InterruptRenderer ──

export interface InterruptRendererProps {
  data: InterruptData;
  onResolve: (resolve: InterruptResolve) => void;
  onActiveChange: (active: boolean) => void;
}

export const InterruptRenderer: FC<InterruptRendererProps> = ({ data, onResolve, onActiveChange }) => {
  useEffect(() => {
    onActiveChange(true);
    return () => onActiveChange(false);
  }, [onActiveChange]);

  if (data.type !== "ask_user") return null;

  return (
    <Box flexDirection="column" marginLeft={2} marginY={1}>
      <Box marginBottom={1}>
        <Text bold color="yellow">{"● "}ask_user</Text>
      </Box>
      <Box marginBottom={1}>
        <MarkdownText text={data.message} />
      </Box>
      <OptionList
        options={data.options}
        allowCustom={data.allowCustom}
        onSelect={(value) => onResolve({ type: "ask_user", value })}
      />
    </Box>
  );
};
