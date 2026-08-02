import React, { useMemo, useState, useEffect, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { getEffectiveProviders } from "@/services/providers/providers.js";
import { setSessionModel, setSessionEffort, getSession } from "@/services/session/sessions.js";
import { closePicker, closePickerWith } from "@/tui/stores/picker-store.js";
import { bumpUsage } from "@/tui/stores/usage-store.js";
import { setStoredEffort } from "@/tui/stores/effort-store.js";
import { colors, glyphs, spacing } from "@/tui/design/tokens.js";
import {
  effortLevelToSymbol,
  cycleEffortLevel,
  resolveEffort,
  DEFAULT_EFFORT,
  type EffortLevel,
} from "@/agents/runtime/effort.js";

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Model picker - opened by `/model`. Enumerates every `provider/modelId` from
 *  the merged config + local providers store, highlights the active session
 *  model, and writes the new choice on Enter. Below the list, a 1:1 Claude-Code
 *  `ModelPicker` effort row: `←/->` cycles low -> medium -> high -> max (CC
 *  `cycleEffortLevel`) when the focused model declares effort support
 *  (`ModelSchema.effort`); Enter commits both model + effort; Esc cancels. */
export const ModelPicker: FC<{ sessionId: string; current: string }> = ({ sessionId, current }) => {
  const models = useMemo(() => {
    const out: Array<{ id: string; display: string; effort: boolean }> = [];
    for (const [pname, p] of Object.entries(getEffectiveProviders())) {
      for (const m of p.models ?? []) {
        const display = (m as any).displayName ?? m.id;
        out.push({ id: `${pname}/${m.id}`, display, effort: m.effort !== false });
      }
    }
    return out;
  }, []);
  const initial = Math.max(0, models.findIndex((m) => m.id === current));
  const [idx, setIdx] = useState(initial);
  const [effort, setEffort] = useState<EffortLevel>(DEFAULT_EFFORT);
  const [hasToggledEffort, setHasToggledEffort] = useState(false);

  // Open on the session's stored effort so the row reflects the current level.
  useEffect(() => {
    let mounted = true;
    void (async () => {
      const s = await getSession(sessionId);
      if (mounted) setEffort(resolveEffort(s?.config.effort));
    })();
    return () => { mounted = false; };
  }, [sessionId]);

  // CC `focusedSupportsEffort` / `focusedSupportsMax`: lucky's per-model
  // capability flag stands in for both (no separate max-only tier).
  const focusedSupportsEffort = !!models[idx]?.effort;
  const focusedDefaultEffort = DEFAULT_EFFORT;
  const displayEffort = effort === "max" && !focusedSupportsEffort ? "high" : effort;

  function commit(i: number): void {
    const chosen = models[i];
    if (!chosen) return;
    void (async () => {
      await setSessionModel(sessionId, chosen.id);
      // CC persists effort on select only when the user toggled it in the picker.
      if (hasToggledEffort) { await setSessionEffort(sessionId, effort); setStoredEffort(effort); }
      bumpUsage();
      // CC `/model` handleSelect: the confirmation message carries the effort.
      closePickerWith({ modelId: chosen.id, display: chosen.display, effort: hasToggledEffort ? effort : undefined });
    })();
  }

  useInput(
    (ch, key) => {
      if (key.escape) { closePicker(); return; }
      if (key.upArrow) { setIdx((i) => Math.max(0, i - 1)); return; }
      if (key.downArrow) { setIdx((i) => Math.min(models.length - 1, i + 1)); return; }
      // CC `modelPicker:decreaseEffort` / `increaseEffort` - cycle effort when
      // the focused model supports it; no-op otherwise (CC parity).
      if (key.leftArrow && focusedSupportsEffort) {
        setEffort((e) => cycleEffortLevel(e, "left"));
        setHasToggledEffort(true);
        return;
      }
      if (key.rightArrow && focusedSupportsEffort) {
        setEffort((e) => cycleEffortLevel(e, "right"));
        setHasToggledEffort(true);
        return;
      }
      if (key.return) { commit(idx); return; }
      if (ch >= "1" && ch <= "9") {
        const n = Number(ch) - 1;
        if (n < models.length) commit(n);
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
      {/* CC ModelPicker effort row (verbatim layout): symbol + "X effort" +
          "(default)" + "← -> to adjust". Shown only when the focused model
          supports effort; else CC's "Effort not supported for <model>". */}
      <Box marginTop={1}>
        {focusedSupportsEffort ? (
          <Text dimColor>
            <Text color={colors.claude}>{effortLevelToSymbol(displayEffort)}</Text> {capitalize(displayEffort)} effort
            {displayEffort === focusedDefaultEffort ? " (default)" : ""}{" "}
            <Text color={colors.subtle}>← → to adjust</Text>
          </Text>
        ) : (
          <Text color={colors.subtle}>Effort not supported for {models[idx]?.display ?? "this model"}</Text>
        )}
      </Box>
      <Box marginTop={spacing.sectionGap}>
        <Text dimColor>↑/↓ navigate · ←/→ effort · 1-9 jump · Enter select · Esc cancel</Text>
      </Box>
    </Box>
  );
};
