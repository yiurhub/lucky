import React, { useRef, type FC } from "react";
import { Box, Text } from "ink";
import { Spinner } from "./primitives/Spinner.js";
import { useElapsed } from "../anim/use-elapsed.js";
import { colors, glyphs, spacing } from "../design/tokens.js";

/** Reasoning block with a live "thinking" animation. While `streaming`: a
 *  magenta spinner + a running `(Ns)` timer + the streaming text body (so the
 *  user watches it think). When done: auto-collapses to a one-line `✻ Thought
 *  Ns` summary. The final elapsed is frozen in a ref so the summary keeps its
 *  value after the timer goes idle. */
export const ThinkingBlock: FC<{ text: string; streaming: boolean }> = ({ text, streaming }) => {
  const live = useElapsed(streaming);
  const finalRef = useRef(0);
  if (streaming && live > finalRef.current) finalRef.current = live;
  const secs = streaming ? live : finalRef.current;

  return (
    <Box flexDirection="column" marginBottom={spacing.sectionGap}>
      <Box flexDirection="row">
        {streaming ? (
          <Spinner context="thinking" />
        ) : (
          <Text color={colors.thinking}>{glyphs.thinking}</Text>
        )}
        <Text dimColor> {streaming ? "Thinking" : "Thought"}{secs > 0 ? ` ${secs}s` : ""}</Text>
      </Box>
      {streaming && (
        <Box marginLeft={spacing.messageIndent}>
          <Text dimColor>{text}</Text>
        </Box>
      )}
    </Box>
  );
};
