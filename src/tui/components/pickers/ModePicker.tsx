import React, { useState, type FC } from "react";
import { Box, Text, useInput } from "ink";
import type { AgentMode } from "@/agents/core/state.js";
import { setMode } from "@/tui/stores/mode-store.js";
import { closePicker } from "@/tui/stores/picker-store.js";
import { colors, glyphs, spacing } from "@/tui/design/tokens.js";

/** Mode picker — opened by `/mode`. Mirrors Claude Code's mode set:
 *  default / plan / accept-edits / bypass-permissions. shift+tab still works
 *  for quick cycling; this picker is the discoverable / scripted path. */
const MODES: Array<{ value: AgentMode; label: string; hint: string }> = [
  { value: "default", label: "default", hint: "run tools straight through" },
  { value: "plan", label: "plan", hint: "read-only — LLM produces a plan, you shift out to execute" },
  { value: "accept-edits", label: "accept-edits", hint: "skip the diff preview for write/update — see the result, not the about-to-write diff" },
  { value: "bypass-permissions", label: "bypass", hint: "skip ALL tool approvals (also via --dangerously-skip-permissions); ask/plan still pause" },
];

export const ModePicker: FC<{ current: AgentMode }> = ({ current }) => {
  const initial = Math.max(0, MODES.findIndex((m) => m.value === current));
  const [idx, setIdx] = useState(initial);

  useInput(
    (ch, key) => {
      if (key.escape) { closePicker(); return; }
      if (key.upArrow) { setIdx((i) => Math.max(0, i - 1)); return; }
      if (key.downArrow) { setIdx((i) => Math.min(MODES.length - 1, i + 1)); return; }
      if (key.return) {
        setMode(MODES[idx].value);
        closePicker();
        return;
      }
      if (ch >= "1" && ch <= "9") {
        const n = Number(ch) - 1;
        if (n < MODES.length) { setMode(MODES[n].value); closePicker(); }
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={colors.brand} paddingX={1} marginY={spacing.sectionGap}>
      <Text bold>Select mode</Text>
      <Text dimColor>current: {current}</Text>
      {MODES.map((m, i) => (
        <Box key={m.value} flexDirection="column">
          <Box>
            <Text color={i === idx ? colors.brand : undefined} bold={i === idx}>
              {i === idx ? `${glyphs.select} ` : "  "}{m.label}
            </Text>
          </Box>
          <Box marginLeft={4}>
            <Text dimColor>{m.hint}</Text>
          </Box>
        </Box>
      ))}
      <Box marginTop={spacing.sectionGap}>
        <Text dimColor>↑/↓ navigate · 1-9 jump · Enter select · Esc cancel</Text>
      </Box>
    </Box>
  );
};
