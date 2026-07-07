import React, { type FC } from "react";
import { Box, Text } from "ink";
import { ThreadPrimitive } from "@assistant-ui/react-ink";
import { Logo } from "./logo.js";
import { colors, glyphs, spacing } from "../design/tokens.js";

/** Curated starters — a couple of example prompts plus /help. Kept short so
 *  the empty state reads like a greeting, not a command wall. */
const SUGGESTIONS = ["What can you do?", "Explain this codebase", "/help"];

/** Empty-state welcome. Persona and model already show in the status bar and
 *  logo, so they are not repeated here. */
export const Welcome: FC = () => (
  <Box flexDirection="column" marginBottom={spacing.sectionGap}>
    <Logo />
    <Box marginTop={spacing.sectionGap} flexDirection="row" flexWrap="wrap">
      {SUGGESTIONS.map((prompt) => (
        <ThreadPrimitive.Suggestion key={prompt} prompt={prompt}>
          <Box marginRight={2}>
            <Text color={colors.brand}>{glyphs.prompt} {prompt}</Text>
          </Box>
        </ThreadPrimitive.Suggestion>
      ))}
    </Box>
    <Box marginTop={1}>
      <Text dimColor>/ commands · /help · ctrl+n new session</Text>
    </Box>
  </Box>
);
