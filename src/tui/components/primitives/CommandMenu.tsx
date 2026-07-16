import React, { type FC } from "react";
import { Box, Text, useWindowSize } from "ink";
import stringWidth from "string-width";
import type { CommandDef } from "../../commands-registry.js";
import { colors, spacing } from "../../design/tokens.js";

/** Inline max rows before the window scrolls (CC: `Math.min(6, rows - 3)`). */
const MAX_VISIBLE = 6;

/** Width-aware truncate that appends `…` — CC's `truncateToWidth`, graphemes
 *  collapsed to chars (command names/descriptions are ASCII here). */
function truncateToWidth(text: string, maxWidth: number): string {
  if (stringWidth(text) <= maxWidth) return text;
  if (maxWidth <= 1) return "…";
  let width = 0;
  let out = "";
  for (const ch of text) {
    const w = stringWidth(ch);
    if (width + w > maxWidth - 1) break;
    out += ch;
    width += w;
  }
  return out + "…";
}

const CommandRow: FC<{
  def: CommandDef;
  maxColumnWidth: number;
  selected: boolean;
  columns: number;
}> = ({ def, maxColumnWidth, selected, columns }) => {
  // Cap the name column at 40% of the terminal width so descriptions get room.
  const maxNameWidth = Math.floor(columns * 0.4);
  const nameWidth = Math.min(maxColumnWidth, maxNameWidth);
  const textColor = selected ? colors.suggestion : undefined;
  const dim = !selected;

  let name = def.name;
  if (stringWidth(name) > nameWidth - 2) name = truncateToWidth(name, nameWidth - 2);
  const paddedName = name + " ".repeat(Math.max(0, nameWidth - stringWidth(name)));

  // Tag only contribution sources (plugin/skill); builtin is the implicit
  // default and left untagged, like CC tagging only workflow commands.
  const tag = def.source && def.source !== "builtin" ? `[${def.source}] ` : "";
  const tagWidth = stringWidth(tag);
  const descWidth = Math.max(0, columns - nameWidth - tagWidth - 4);
  const desc = def.description ? truncateToWidth(def.description.replace(/\s+/g, " "), descWidth) : "";

  return (
    <Text wrap="truncate">
      <Text color={textColor} dimColor={dim}>{paddedName}</Text>
      {tag ? <Text dimColor>{tag}</Text> : null}
      <Text color={textColor} dimColor={dim}>{desc}</Text>
    </Text>
  );
};

/** `/` autocomplete popup — CC's `PromptInputFooterSuggestions` (non-overlay
 *  inline mode). One row per command: a name column padded to 40% of the
 *  terminal, an optional `[plugin]`/`[skill]` source tag, and a truncated
 *  description. Selection is shown by colour (suggestion vs dim), not a glyph,
 *  and the selected row is kept centred inside a max-6 scroll window anchored
 *  to the bottom of the available space. */
export const CommandMenu: FC<{ defs: CommandDef[]; selected: number }> = ({ defs, selected }) => {
  const { columns = 80, rows = 24 } = useWindowSize();
  if (defs.length === 0) return null;

  const maxColumnWidth = Math.max(...defs.map((d) => stringWidth(d.name))) + 5;
  const maxVisible = Math.min(MAX_VISIBLE, Math.max(1, rows - 3));
  const startIndex = Math.max(0, Math.min(selected - Math.floor(maxVisible / 2), defs.length - maxVisible));
  const endIndex = Math.min(startIndex + maxVisible, defs.length);
  const visible = defs.slice(startIndex, endIndex);

  return (
    <Box flexDirection="column" justifyContent="flex-end" paddingLeft={spacing.messageIndent}>
      {visible.map((d, i) => (
        <CommandRow
          key={d.name}
          def={d}
          maxColumnWidth={maxColumnWidth}
          selected={startIndex + i === selected}
          columns={columns}
        />
      ))}
    </Box>
  );
};
