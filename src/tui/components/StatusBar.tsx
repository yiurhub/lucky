import React, { type FC, useState, useEffect } from "react";
import { Box, Text } from "ink";
import { colors, border, glyphs } from "@/tui/design/tokens.js";
import type { AgentMode } from "@/agents/core/state.js";
import { computeSessionStats } from "@/services/session/sessions.js";
import { useUsageVersion } from "@/tui/stores/usage-store.js";

const MODE_DISPLAY: Record<AgentMode, { label: string; color: string }> = {
  default: { label: "default", color: colors.muted },
  plan: { label: "plan", color: colors.brand },
  "accept-edits": { label: "accept-edits", color: colors.tool },
  "bypass-permissions": { label: "bypass", color: colors.muted },
};

/** One-line status: session · persona · sandbox · namespace · model · mode · cost · ctx%.
 *  Agent orchestration lives behind `/agents` (text list) and `/tasks`
 *  (toggle panel) — kept out of the always-on bar so the bar stays
 *  one compact line. */
export const StatusBar: FC<{
  sessionId: string;
  personaName: string;
  modelName: string;
  sandboxStatus: string;
  namespaceDir: string;
  mode: AgentMode;
}> = ({ sessionId, personaName, modelName, sandboxStatus, namespaceDir, mode }) => {
  const shortNs = namespaceDir.replace(/\\/g, "/").split("/").pop() || "";
  const md = MODE_DISPLAY[mode];
  const usageVersion = useUsageVersion();
  const [cost, setCost] = useState<string | null>(null);
  const [ctxFill, setCtxFill] = useState<number | null>(null);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const stats = await computeSessionStats(sessionId, true);
      if (!mounted) return;
      if (stats?.cost !== undefined && stats.cost > 0) {
        setCost(`$${stats.cost.toFixed(4)}`);
      } else {
        setCost(null);
      }
      if (stats?.usage !== undefined) {
        setCtxFill(Math.round(stats.usage * 100));
      } else {
        setCtxFill(null);
      }
    })();
    return () => { mounted = false; };
  }, [sessionId, usageVersion]);

  const Sep = () => <Text dimColor> {glyphs.sep} </Text>;
  return (
    <Box borderStyle={border.statusBar} paddingLeft={1} paddingRight={1} flexDirection="column">
      <Box>
        <Text color={colors.brand}>sid:{sessionId}</Text>
        {personaName && (<><Sep /><Text color={colors.warn}>{personaName}</Text></>)}
        <Sep />
        <Text color={colors.ok}>{sandboxStatus} sandbox</Text>
        {shortNs && (<><Sep /><Text dimColor>ns:{shortNs}</Text></>)}
        <Sep />
        <Text dimColor>{modelName}</Text>
        <Sep />
        <Text color={md.color}>{md.label}</Text>
        {cost !== null && (<><Sep /><Text color={colors.info}>{cost}</Text></>)}
        {ctxFill !== null && (<><Sep /><Text dimColor>{ctxFill}%</Text></>)}
      </Box>
    </Box>
  );
};
