import React, { useEffect, useState, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { listAgents, type AgentRecord } from "@/agents/core/registry.js";
import { closePicker } from "@/tui/stores/picker-store.js";
import { colors, spacing } from "@/tui/design/tokens.js";

/** Multi-agent panel — mirrors ModelPicker / ModePicker pattern.
 *  Opened by `/agents`; Esc closes (handled by useInput + closePicker,
 *  same as ModePicker). Lists every registered agent with status dot,
 *  description, parent, and time-active. The 1-9 keyboard switches the
 *  active agent. */
const DOT: Record<AgentRecord["status"], string> = {
  running: "●",
  idle: "○",
  done: "✓",
  failed: "✗",
  killed: "⊘",
};
const DOT_COLOR: Record<AgentRecord["status"], string> = {
  running: colors.tool,
  idle: colors.muted,
  done: colors.ok,
  failed: colors.err,
  killed: colors.err,
};

function fmtAgo(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

export const AgentsPanel: FC<{
  active: string;
  onSwitch: (name: string) => void;
}> = ({ active, onSwitch }) => {
  const [agents, setAgents] = useState<AgentRecord[]>(() => {
    try { return listAgents(); } catch { return []; }
  });
  useEffect(() => {
    const refresh = (): void => {
      try { setAgents(listAgents()); } catch { /* keep last */ }
    };
    refresh();
    const id = setInterval(refresh, 1000);
    return () => clearInterval(id);
  }, []);

  useInput((ch, key) => {
    if (key.escape) { closePicker(); return; }
    if (ch >= "1" && ch <= "9") {
      const slot = Number(ch);
      const names = ["main", ...agents.map((a) => a.name).filter((n) => n !== "main")];
      if (slot <= names.length) onSwitch(names[slot - 1]);
    }
  }, { isActive: true });

  const running = agents.filter((a) => a.status === "running").length;
  const summary = agents.length === 0
    ? "no agents"
    : `${agents.length} agent${agents.length === 1 ? "" : "s"} · ${running} running`;

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={colors.brand} paddingX={1} marginY={spacing.sectionGap}>
      <Box>
        <Text bold>Agents</Text>
        <Text>  </Text>
        <Text>{summary}</Text>
        <Box flexGrow={1} />
        <Text dimColor>1-9 switch · Esc close</Text>
      </Box>
      {agents.length === 0 ? (
        <Text dimColor>  no registered agents</Text>
      ) : (
        agents.map((a, i) => {
          const isActive = a.name === active;
          const dot = DOT[a.status];
          const dotColor = DOT_COLOR[a.status];
          return (
            <Box key={a.name} flexDirection="column">
              <Box>
                <Text color={isActive ? colors.brand : colors.muted} bold={isActive}>
                  [{i + 1}]{isActive ? "▶" : " "} {a.name}
                </Text>
                <Text color={dotColor}> {dot} {a.status}</Text>
                <Text dimColor> · {fmtAgo(a.lastActiveAt)}</Text>
              </Box>
              <Box marginLeft={6}>
                <Text dimColor>{a.description.slice(0, 60) || "—"}</Text>
                {a.parentName && <Text dimColor> · parent: {a.parentName}</Text>}
                {a.pendingCommand && <Text color={colors.warn}> · ⏎ pending</Text>}
              </Box>
            </Box>
          );
        })
      )}
    </Box>
  );
};
