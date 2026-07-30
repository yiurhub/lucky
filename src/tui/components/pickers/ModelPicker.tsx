import React, { useMemo, useState, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { getEffectiveProviders } from "@/services/providers/providers.js";
import { setSessionModel } from "@/services/session/sessions.js";
import { closePicker } from "@/tui/stores/picker-store.js";
import { colors, glyphs, spacing } from "@/tui/design/tokens.js";

/** Model picker — opened by `/model`. Enumerates every `provider/modelId`
 *  from the merged config + local providers store, highlights the active
 *  session model, and writes the new choice to session.json on Enter.
 *  Esc cancels. */
export const ModelPicker: FC<{ sessionId: string; current: string }> = ({ sessionId, current }) => {
  const models = useMemo(() => {
    const out: Array<{ id: string; display: string }> = [];
    for (const [pname, p] of Object.entries(getEffectiveProviders())) {
      for (const m of p.models ?? []) {
        const display = (m as any).displayName ?? m.id;
        out.push({ id: `${pname}/${m.id}`, display });
      }
    }
    return out;
  }, []);
  const initial = Math.max(0, models.findIndex((m) => m.id === current));
  const [idx, setIdx] = useState(initial);

  useInput(
    (ch, key) => {
      if (key.escape) { closePicker(); return; }
      if (key.upArrow) { setIdx((i) => Math.max(0, i - 1)); return; }
      if (key.downArrow) { setIdx((i) => Math.min(models.length - 1, i + 1)); return; }
      if (key.return) {
        const chosen = models[idx];
        if (chosen) {
          void setSessionModel(sessionId, chosen.id).then(() => closePicker());
        }
        return;
      }
      if (ch >= "1" && ch <= "9") {
        const n = Number(ch) - 1;
        if (n < models.length) {
          const chosen = models[n];
          void setSessionModel(sessionId, chosen.id).then(() => closePicker());
        }
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={colors.brand} paddingX={1} marginY={spacing.sectionGap}>
      <Text bold>Select model</Text>
      <Text dimColor>current: {current || "(default)"}</Text>
      {models.map((m, i) => (
        <Box key={m.id}>
          <Text color={i === idx ? colors.brand : undefined} bold={i === idx}>
            {i === idx ? `${glyphs.select} ` : "  "}{m.display}
          </Text>
          <Text dimColor> {m.id}</Text>
        </Box>
      ))}
      <Box marginTop={spacing.sectionGap}>
        <Text dimColor>↑/↓ navigate · 1-9 jump · Enter select · Esc cancel</Text>
      </Box>
    </Box>
  );
};
