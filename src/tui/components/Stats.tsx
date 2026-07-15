import React, { type FC, useEffect, useState } from "react";
import { Box, Text, Newline } from "ink";
import { colors } from "../design/tokens.js";

interface SessionUsageStats {
  cost: number;
  usage: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindowFillPct: number;
  model: string;
}

export const Stats: FC<{ onClose: () => void }> = ({ onClose }) => {
  const [stats, setStats] = useState<SessionUsageStats | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const baseUrl = `http://localhost:14521`;
        const sessionId = "main"; // TODO: get from context
        const res = await fetch(`${baseUrl}/api/v1/usage/session/${sessionId}`);
        if (res.ok && mounted) {
          const data = await res.json() as SessionUsageStats;
          setStats(data);
        }
      } catch {
        // Ignore fetch errors
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, []);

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
