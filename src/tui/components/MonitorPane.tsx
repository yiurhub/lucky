import React, { useEffect, useState, type FC } from "react";
import { Box, Text } from "ink";
import { getAgent, type AgentRecord } from "@/agents/core/registry.js";
import { colors, spacing } from "@/tui/design/tokens.js";

/** Split-pane monitor — passive view of another registered agent. Shows
 *  status, last activity, and the most recent commands queued to this
 *  agent (typically routed via @mention from the main agent or another
 *  sibling). No input — read-only. Polls the registry at 500 ms so the
 *  pendingCommand field surfaces new messages without an extra bus event. */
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

export const MonitorPane: FC<{ agentName: string }> = ({ agentName }) => {
  const [agent, setAgent] = useState<AgentRecord | undefined>(() => getAgent(agentName));
  const [log, setLog] = useState<string[]>([]);
  const [lastSeen, setLastSeen] = useState<string | undefined>(agent?.pendingCommand);

  useEffect(() => {
    const id = setInterval(() => {
      const a = getAgent(agentName);
      setAgent(a);
      const pending = a?.pendingCommand;
      if (pending && pending !== lastSeen) {
        setLog((l) => [pending, ...l].slice(0, 20));
        setLastSeen(pending);
      } else if (!pending && lastSeen) {
        setLastSeen(undefined);
      }
    }, 500);
    return () => clearInterval(id);
  }, [agentName, lastSeen]);

  if (!agent) {
    return (
      <Box flexDirection="column" borderStyle="round" borderColor={colors.muted} paddingX={1} marginY={spacing.sectionGap}>
        <Text dimColor>No agent "{agentName}" (Ctrl+\ to close, /watch &lt;name&gt; to switch)</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={colors.brand} paddingX={1} marginY={spacing.sectionGap} width="100%">
      <Box>
        <Text bold>↪ @{agentName}</Text>
        <Text>  </Text>
        <Text color={DOT_COLOR[agent.status]}>{DOT[agent.status]} {agent.status}</Text>
      </Box>
      <Text dimColor>{agent.description || "—"}</Text>
      <Text dimColor>session: {agent.sessionId} · active {fmtAgo(agent.lastActiveAt)}</Text>
      <Text> </Text>
      <Text dimColor>Recent messages:</Text>
      {log.length === 0 ? (
        <Text dimColor>  (none yet)</Text>
      ) : (
        log.map((m, i) => (
          <Box key={i} flexDirection="column">
            <Text>  · <Text dimColor>{m.slice(0, 100)}{m.length > 100 ? "…" : ""}</Text></Text>
          </Box>
        ))
      )}
    </Box>
  );
};