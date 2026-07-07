import React, { type FC } from "react";
import { Box, Text } from "ink";
import type { CommandDef } from "../../commands-registry.js";
import { colors, glyphs, spacing } from "../../design/tokens.js";

/** `/` autocomplete popup (Claude-Code style). Each row: a selection marker,
 *  the command name (bold + accent when selected), a dim one-line description,
 *  and a dim args hint. Description column is aligned to the longest name.
 *  Navigation/submit semantics live in the host (InputArea). */
export const CommandMenu: FC<{ defs: CommandDef[]; selected: number }> = ({ defs, selected }) => {
  if (defs.length === 0) return null;
  const nameWidth = Math.max(...defs.map((d) => d.name.length));
  return (
    <Box flexDirection="column" paddingLeft={spacing.messageIndent}>
      {defs.map((d, i) => {
        const active = i === selected;
        return (
          <Box key={d.name} flexDirection="row">
            <Text color={active ? colors.brand : undefined}>
              {active ? glyphs.select : " "}{" "}
            </Text>
            <Text bold={active} color={active ? colors.brand : undefined}>
              {d.name.padEnd(nameWidth)}
            </Text>
            {d.subcommands && <Text dimColor> ▸</Text>}
            {d.description && <Text dimColor>  {d.description}</Text>}
            {d.args && <Text dimColor>  {d.args}</Text>}
          </Box>
        );
      })}
    </Box>
  );
};
