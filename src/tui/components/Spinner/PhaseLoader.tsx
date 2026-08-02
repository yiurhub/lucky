import React, { type FC } from "react";
import { Box, Text } from "ink";
import { usePhase } from "@/tui/stores/phase-store.js";
import { spacing, colors, glyphs } from "@/tui/design/tokens.js";
import { useInterruptActive } from "@/tui/components/InterruptProvider.js";
import { useAuiState } from "@/tui/stubs/aui-react-ink.js";
import { useElapsed } from "./use-elapsed.js";
import { SpinnerRow } from "./Spinner.js";

/** Bottom status line: CC `SpinnerAnimationRow` (rotating verb + shimmer +
 *  elapsed/↓tokens suffix) driven by the agent's coarse phase. Returns null
 *  on the hidden `done` phase so the row vanishes cleanly between turns. Sits
 *  inside `LoadingPrimitive.Root`, which gates the block to "thread is
 *  running" — so this only paints while a turn is in flight. Compaction flips
 *  the row to the blue "Compacting conversation…" system spinner — CC
 *  verbatim, no progress bar.
 *
 *  When an interrupt paused the turn, the working spinner is replaced with a
 *  static "awaiting your decision" marker — otherwise the spinner + climbing
 *  elapsed reads as "still loading" while the agent is actually blocked on the
 *  user's approve/reject (the plan-approval "hang" symptom). */
export const PhaseLoader: FC = () => {
  const [phase, progress] = usePhase();
  const interruptActive = useInterruptActive();
  // CC parity: the spinner shows only while a turn is running (isLoading).
  // Phase alone can't gate this - the agent doesn't emit a `phase` chunk
  // during model streaming, so phase stays `init` mid-turn. `isRunning`
  // (set by the runtime on send, cleared when the adapter generator
  // settles) is the true "turn in flight" signal, and also hides the
  // spinner on startup before any conversation has started.
  const isRunning = useAuiState((s) => s.isRunning);
  if (!isRunning) return null;
  if (interruptActive) {
    return (
      <Box marginY={spacing.sectionGap} marginLeft={spacing.messageIndent} flexDirection="row">
        <Text color={colors.warn}>{glyphs.pause}</Text>
        <Text color={colors.warn}> Awaiting your decision</Text>
      </Box>
    );
  }
  return (
    <>
      <SpinnerRow phase={phase} compactionProgress={progress} />
      <SpinnerTip />
    </>
  );
};

/** CC `effectiveTip`: a dim `⎿ Tip:` line beneath the spinner, surfaced after
 *  coarse elapsed thresholds. Ported from CC's SpinnerWithVerb tip block —
 *  /compact at 30s (lucky's context-summarising command) and CC's exact /clear
 *  string at 30min (lucky has /clear). The /btw tip is omitted (lucky has no
 *  /btw). Mounted in PhaseLoader's active branch so it remounts each turn and
 *  the elapsed counter resets, mirroring CC's per-turn loadingStartTimeRef. */
const SpinnerTip: FC = () => {
  const elapsed = useElapsed(true);
  const tip =
    elapsed > 1800
      ? "Use /clear to start fresh when switching topics and free up context"
      : elapsed > 30
        ? "Use /compact to summarize the conversation and free up context"
        : null;
  if (!tip) return null;
  return (
    <Box marginLeft={spacing.messageIndent} flexDirection="row">
      <Text dimColor>{glyphs.branch} Tip: {tip}</Text>
    </Box>
  );
};
