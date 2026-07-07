import React, { type FC } from "react";
import { Box, Text } from "ink";
import { ThreadPrimitive } from "@assistant-ui/react-ink";
import { Logo } from "./logo.js";
import { colors, spacing } from "../design/tokens.js";

/** Curated starters — a couple of example prompts plus /help. Kept short so
 *  the empty state reads like a greeting, not a command wall. */
const SUGGESTIONS = ["What can you do?", "Explain this codebase", "/help"];

/** Empty-state welcome: brand, a one-line greeting, a few curated starters,
 *  and a hint line. Replaces the old full-command listing. */
export const Welcome: FC<{ personaName?: string; modelName?: string }> = ({ personaName, modelName }) => (
  <Box flexDirection="column" marginBottom={spacing.sectionGap}>
    <Logo />
    {(personaName || modelName) && (
      <Box marginTop={spacing.sectionGap} flexDirection="row">
        {personaName && <Text color={colors.assistant}>{personaName}</Text>}
        {modelName && <Text dimColor> · {modelName}</Text>}
      </Box>
    )}
    <Box marginTop={spacing.sectionGap} flexDirection="row">
      {SUGGESTIONS.map((prompt) => (
        <ThreadPrimitive.Suggestion key={prompt} prompt={prompt}>
          <Box paddingX={1}>
            <Text color={colors.brand}>{prompt}</Text>
          </Box>
        </ThreadPrimitive.Suggestion>
      ))}
    </Box>
    <Box marginTop={spacing.sectionGap}>
      <Text dimColor>Type / for commands · /help for help · ctrl+n new session</Text>
    </Box>
  </Box>
);
