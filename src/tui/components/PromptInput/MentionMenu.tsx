import React, { type FC } from "react";
import { Box, Text } from "ink";
import { colors, glyphs, spacing } from "@/tui/design/tokens.js";

/** `@` autocomplete popup — lists registered agent names that match the
 *  partial typed after `@`. Mirrors CommandMenu layout: selection marker,
 *  bold + accent when selected, dim description for context. */
export const MentionMenu: FC<{ names: string[]; selected: number }> = ({ names, selected }) => {
  if (names.length === 0) return null;
  return (
    <Box flexDirection="column" paddingLeft={spacing.messageIndent}>
      {names.map((name, i) => {
        const active = i === selected;
        return (
          <Box key={name} flexDirection="row">
            <Text color={active ? colors.brand : undefined}>
              {active ? glyphs.select : " "}{" "}
            </Text>
            <Text bold={active} color={active ? colors.brand : undefined}>
              @{name}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
};