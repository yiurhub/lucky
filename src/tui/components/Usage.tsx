import React, { type FC, useEffect, useState } from "react";
import { Box, Text, Newline } from "ink";
import { colors } from "@/tui/design/tokens.js";
import { computeSessionStats } from "@/services/session/sessions.js";

interface UsageStats {
  cost: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindowFillPct: number;
  model: string;
}

export const Usage: FC<{ sessionId: string; onClose: () => void }> = ({ sessionId, onClose }) => {
  const [stats, setStats] = useState<UsageStats | null>(null);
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
      <Box flexDirection="column">
        <Text color={colors.muted}>Loading usage data...</Text>
      </Box>
    );
  }

  if (!stats) {
    return (
      <Box flexDirection="column">
        <Text color={colors.err}>Failed to load usage data</Text>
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

  return (
    <Box flexDirection="column" padding={1}>
      <Box marginBottom={1}>
        <Text bold color={colors.brand}>Usage Statistics</Text>
      </Box>

      <Box flexDirection="column" marginBottom={1}>
        <Text color={colors.muted}>Session Cost:</Text>
        <Text>{stats.cost > 0 ? `$${stats.cost.toFixed(4)}` : "No cost yet"}</Text>
      </Box>

      <Box flexDirection="column" marginBottom={1}>
        <Text color={colors.muted}>Tokens:</Text>
        <Text>  Input:  {formatNumber(stats.tokens.input)}</Text>
        <Text>  Output: {formatNumber(stats.tokens.output)}</Text>
        {stats.tokens.cacheRead > 0 && (
          <Text>  Cache R: {formatNumber(stats.tokens.cacheRead)}</Text>
        )}
        {stats.tokens.cacheWrite > 0 && (
          <Text>  Cache W: {formatNumber(stats.tokens.cacheWrite)}</Text>
        )}
      </Box>

      <Box flexDirection="column" marginBottom={1}>
        <Text color={colors.muted}>Context Window:</Text>
        <Text>  {stats.contextWindowFillPct}% filled</Text>
      </Box>

      <Box flexDirection="column" marginBottom={1}>
        <Text color={colors.muted}>Model:</Text>
        <Text>  {stats.model}</Text>
      </Box>

      <Newline />
      <Text dimColor>Press Esc to close</Text>
    </Box>
  );
};
