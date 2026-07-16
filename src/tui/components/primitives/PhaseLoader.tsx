import React, { type FC } from "react";
import { Box, Text } from "ink";
import { usePhase } from "../../phase-store.js";
import { spacing, colors, glyphs } from "../../design/tokens.js";
import { useInterruptActive } from "../InterruptProvider.js";
import { SpinnerRow } from "./Spinner.js";

/** Bottom status line: a CC SpinnerAnimationRow (rotating verb + shimmer +
 *  elapsed/↓tokens suffix) driven by the agent's coarse phase. Returns null
 *  on the hidden `done` phase so the row vanishes cleanly between turns. Sits
 *  inside `LoadingPrimitive.Root`, which gates the block to "thread is
 *  running" — so this only paints while a turn is in flight. Compaction flips
 *  the row to the blue "Compacting conversation" system spinner.
 *
 *  When an interrupt paused the turn, the working spinner is replaced with a
 *  static "awaiting your decision" marker — otherwise the spinner + climbing
 *  elapsed reads as "still loading" while the agent is actually blocked on the
 *  user's approve/reject (the plan-approval "hang" symptom). */
export const PhaseLoader: FC = () => {
  const phase = usePhase();
  const interruptActive = useInterruptActive();
  if (phase === "done") return null;
  if (interruptActive) {
    return (
      <Box marginY={spacing.sectionGap} marginLeft={spacing.messageIndent} flexDirection="row">
        <Text color={colors.warn}>{glyphs.pause}</Text>
        <Text color={colors.warn}> Awaiting your decision</Text>
      </Box>
    );
  }
  return <SpinnerRow phase={phase} />;
};
