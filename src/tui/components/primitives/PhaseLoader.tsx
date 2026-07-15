import React, { type FC } from "react";
import { Box, Text } from "ink";
import { LoadingPrimitive } from "@assistant-ui/react-ink";
import { usePhase } from "../../phase-store.js";
import { phases, spacing, colors, glyphs } from "../../design/tokens.js";
import { useInterruptActive } from "../InterruptProvider.js";
import { Spinner } from "./Spinner.js";

/** Bottom status line: reflects the agent's coarse phase via a context
 *  spinner + label + thread-scoped elapsed. Returns null on hidden phases
 *  (`done`) so the row vanishes cleanly between turns. Sits inside
 *  `LoadingPrimitive.Root`, which gates the whole block to "thread is
 *  running" — so this only paints while a turn is in flight.
 *
 *  When an interrupt paused the turn, the working spinner is replaced with a
 *  static "awaiting your decision" marker — otherwise the spinner + climbing
 *  elapsed reads as "still loading" while the agent is actually blocked on the
 *  user's approve/reject (the plan-approval "hang" symptom). */
export const PhaseLoader: FC = () => {
  const phase = usePhase();
  const def = phases[phase];
  const interruptActive = useInterruptActive();
  if (def.hide) return null;
  if (interruptActive) {
    return (
      <Box marginY={spacing.sectionGap} marginLeft={spacing.messageIndent} flexDirection="row">
        <Text color={colors.warn}>{glyphs.pause}</Text>
        <Text color={colors.warn}> Awaiting your decision</Text>
      </Box>
    );
  }
  return (
    <Box marginY={spacing.sectionGap} marginLeft={spacing.messageIndent} flexDirection="row">
      <Spinner context={def.spinner} />
      <Text color={def.color}> {def.label}</Text>
      <LoadingPrimitive.ElapsedTime dimColor />
    </Box>
  );
};
