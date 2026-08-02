import React, { useEffect, useRef, useState, type FC } from "react";
import { Box, Text } from "ink";
import { getEffortNotificationText } from "@/agents/runtime/effort.js";
import { useUsageVersion } from "@/tui/stores/usage-store.js";
import { setStoredEffort } from "@/tui/stores/effort-store.js";
import { spacing } from "@/tui/design/tokens.js";

/** CC PromptInput "effort-level" notification: a dim "◉ max · /effort" line
 *  above the input, shown for 12s (CC `timeoutMs: 12_000`) on startup and
 *  whenever the effort changes (/effort, ModelPicker commit) — CC adds the
 *  same keyed high-priority notification from the same derived text, so a
 *  re-add with the same text is a no-op. Suppressed while the session model
 *  doesn't support effort (the value is display-only then). Also seeds the
 *  effort store for the spinner suffix — one stats fetch serves both. */
export const EffortNotice: FC<{ sessionId: string }> = ({ sessionId }) => {
  const usageVersion = useUsageVersion();
  const [visible, setVisible] = useState(false);
  const [text, setText] = useState("");
  const lastTextRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { computeSessionStats } = await import("@/services/session/sessions.js");
      const stats = await computeSessionStats(sessionId);
      if (cancelled || !stats) return;
      setStoredEffort(stats.effort);
      const next = getEffortNotificationText(stats.effort, stats.modelId);
      if (!next || next === lastTextRef.current) return;
      lastTextRef.current = next;
      setText(next);
      setVisible(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setVisible(false), 12_000);
    })().catch(() => { /* session cold - keep prior state */ });
    return () => { cancelled = true; };
  }, [sessionId, usageVersion]);

  if (!visible) return null;
  return (
    <Box marginLeft={spacing.messageIndent} marginTop={spacing.sectionGap}>
      <Text dimColor wrap="truncate">{text}</Text>
    </Box>
  );
};
