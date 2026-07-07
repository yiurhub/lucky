import React, { type FC } from "react";
import { Box, Text } from "ink";
import { LoadingPrimitive } from "@assistant-ui/react-ink";
import { usePhase } from "../../phase-store.js";
import { phases, spacing } from "../../design/tokens.js";
import { Spinner } from "./Spinner.js";

/** Bottom status line: reflects the agent's coarse phase via a context
 *  spinner + label + thread-scoped elapsed. Returns null on hidden phases
 *  (`done`) so the row vanishes cleanly between turns. Sits inside
 *  `LoadingPrimitive.Root`, which gates the whole block to "thread is
 *  running" — so this only paints while a turn is in flight. */
export const PhaseLoader: FC = () => {
  const phase = usePhase();
  const def = phases[phase];
  if (def.hide) return null;
  return (
    <Box marginY={spacing.sectionGap} marginLeft={spacing.messageIndent} flexDirection="row">
      <Spinner context={def.spinner} />
      <Text color={def.color}> {def.label}</Text>
      <LoadingPrimitive.ElapsedTime dimColor />
    </Box>
  );
};
