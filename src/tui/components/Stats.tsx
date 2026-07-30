import React, { type FC, useEffect, useState } from "react";
import { Box, Text, Newline } from "ink";
import { colors } from "@/tui/design/tokens.js";
import { computeSessionStats } from "@/services/session/sessions.js";

interface SessionUsageStats {
  cost: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindowFillPct: number;
  model: string;
}

export const Stats: FC<{ sessionId: string; onClose: () => void }> = ({ sessionId, onClose }) => {
  const [stats, setStats] = useState<SessionUsageStats | null>(null);
  const [loading, setLoading] = useState(true);

  // The TUI runs in the same process as the services — call the session
  // service directly instead of HTTP-fetching our own API (the HTTP layer
  // exists only for the separate live2d frontend).
  useEffect(() => {
    let mounted = true;
    void (async () => {
      const s = await computeSessionStats(sessionId, true);
      if (!mounted) return;
      setStats(s ? {
        cost: s.cost ?? 0,
        tokens: {
          input: s.tokensByRole.input,
          output: s.tokensByRole.output,
          cacheRead: s.cacheRead,
          cacheWrite: s.cacheWrite,
        },
        contextWindowFillPct: s.usage,
        model: s.modelId,
      } : null);
      setLoading(false);
    })();
    return () => { mounted = false; };
  }, [sessionId]);

  if (loading) {
    return (
      <Box flexDirection="column" padding={2}>
        <Text color={colors.muted}>Loading statistics...</Text>
      </Box>
    );
  }

  if (!stats) {
    return (
      <Box flexDirection="column" padding={2}>
        <Text color={colors.err}>Failed to load statistics</Text>
        <Newline />
        <Text dimColor>Press Esc to close</Text>
      </Box>
    );
  }

  const formatNumber = (n: number) => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return n.toString();
  };

  const totalTokens = stats.tokens.input + stats.tokens.output;
  const cacheTotal = stats.tokens.cacheRead + stats.tokens.cacheWrite;

  return (
    <Box flexDirection="column" padding={2}>
      <Box marginBottom={1}>
        <Text bold color={colors.brand}>Usage Statistics & Activity</Text>
      </Box>

      <Box flexDirection="column" marginBottom={1} borderStyle="round" padding={1}>
        <Text bold color={colors.muted}>Session Overview</Text>
        <Newline />
        <Text>Total Cost: {stats.cost > 0 ? `$${stats.cost.toFixed(4)}` : "No cost yet"}</Text>
        <Text>Total Tokens: {formatNumber(totalTokens)}</Text>
        <Text>Model: {stats.model}</Text>
      </Box>

      <Box flexDirection="column" marginBottom={1} borderStyle="round" padding={1}>
        <Text bold color={colors.muted}>Token Breakdown</Text>
        <Newline />
        <Text>Input Tokens:  {formatNumber(stats.tokens.input)}</Text>
        <Text>Output Tokens: {formatNumber(stats.tokens.output)}</Text>
        {cacheTotal > 0 && (
          <>
            <Text>Cache Read:    {formatNumber(stats.tokens.cacheRead)}</Text>
            <Text>Cache Write:   {formatNumber(stats.tokens.cacheWrite)}</Text>
          </>
        )}
      </Box>

      <Box flexDirection="column" marginBottom={1} borderStyle="round" padding={1}>
        <Text bold color={colors.muted}>Context Window</Text>
        <Newline />
        <Text>Filled: {stats.contextWindowFillPct}%</Text>
        <Box marginTop={1}>
          <Text>
            {Array.from({ length: 20 }).map((_, i) => {
              const filled = (i / 20) * 100 < stats.contextWindowFillPct;
              return (
                <Text key={i} color={filled ? colors.info : colors.muted}>
                  {filled ? "█" : "░"}
                </Text>
              );
            })}
          </Text>
        </Box>
      </Box>

      <Box flexDirection="column" marginBottom={1} borderStyle="round" padding={1}>
        <Text bold color={colors.muted}>Cost Efficiency</Text>
        <Newline />
        {totalTokens > 0 && stats.cost > 0 ? (
          <Text>Cost per 1K tokens: ${(stats.cost / (totalTokens / 1000)).toFixed(4)}</Text>
        ) : (
          <Text dimColor>No data yet</Text>
        )}
      </Box>

      <Newline />
      <Text dimColor>Press Esc to close</Text>
    </Box>
  );
};
