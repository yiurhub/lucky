import React, { type FC, memo } from "react";
import { Box, Text, useWindowSize as useTerminalSize } from "ink";
import stringWidth from "string-width";
import { displayWidth, truncateToWidth, truncatePathMiddle } from "@/tui/utils/format.js";
import type { CommandDef, CommandSource } from "@/tui/commands/registry.js";
import { colors, spacing } from "@/tui/design/tokens.js";

/** Inline max rows before the window scrolls (CC: `Math.min(6, rows - 3)`). */
const MAX_VISIBLE = 6;

/** CC `PromptInputFooterSuggestions.SuggestionItem` port. `id` is the
 *  stable key across the list (used for selection matching + icon
 *  prefix detection: `file-`, `mcp-resource-`, `agent-`). */
export type SuggestionItem = {
  id: string;
  displayText: string;
  tag?: string;
  description?: string;
  color?: string;
  source?: CommandSource;
};

/** CC `getIcon(itemId)` — unified-suggestion id prefixes pick their
 *  glyph; everything else falls through to `+` (the command-list
 *  default). Lucky doesn't currently surface file / mcp / agent
 *  suggestion rows in this menu, but the contract matches so callers
 *  can pass any `SuggestionItem` and rendering stays correct. */
function getIcon(id: string): string {
  if (id.startsWith("file-")) return "+";
  if (id.startsWith("mcp-resource-")) return "◇";
  if (id.startsWith("agent-")) return "*";
  return "+";
}

/** CC `isUnifiedSuggestion` — file / mcp / agent rows render single-
 *  line with icon + name + description. Commands render the
 *  padded-name column instead. */
function isUnified(id: string): boolean {
  return id.startsWith("file-") || id.startsWith("mcp-resource-") || id.startsWith("agent-");
}

/** CC `SuggestionItemRow` port — single row, two layouts. Selection
 *  flips color to `colors.suggestion`; everything else dims. */
const SuggestionItemRow: FC<{
  item: SuggestionItem;
  maxColumnWidth: number;
  isSelected: boolean;
}> = memo(({ item, maxColumnWidth, isSelected }) => {
  const { columns } = useTerminalSize();
  const textColor = isSelected ? colors.suggestion : item.color;
  const dim = !isSelected;

  if (isUnified(item.id)) {
    const icon = getIcon(item.id);
    const isFile = item.id.startsWith("file-");
    const isMcp = item.id.startsWith("mcp-resource-");
    const sepWidth = item.description ? 3 : 0;
    let displayText = item.displayText;
    if (isFile) {
      const descReserve = item.description ? Math.min(20, displayWidth(item.description)) : 0;
      const maxPathLength = columns - 2 - 4 - sepWidth - descReserve;
      displayText = truncatePathMiddle(item.displayText, maxPathLength);
    } else if (isMcp) {
      displayText = truncateToWidth(item.displayText, 30);
    }
    const available = columns - 2 - displayWidth(displayText) - sepWidth - 4;
    const desc = item.description
      ? truncateToWidth(item.description.replace(/\s+/g, " "), Math.max(0, available))
      : "";
    const line = item.description ? `${icon} ${displayText} – ${desc}` : `${icon} ${displayText}`;
    return (
      <Text wrap="truncate">
        <Text color={textColor} dimColor={dim}>{line}</Text>
      </Text>
    );
  }

  // Non-unified (command) layout — CC: name column capped at 40% of
  // terminal width, padded; tag column [source]; description clipped
  // to remaining width.
  const maxNameWidth = Math.floor(columns * 0.4);
  const nameWidth = Math.min(maxColumnWidth, maxNameWidth);
  let name = item.displayText;
  if (displayWidth(name) > nameWidth - 2) name = truncateToWidth(name, nameWidth - 2);
  const paddedName = name + " ".repeat(Math.max(0, nameWidth - displayWidth(name)));

  const tag = item.source && item.source !== "builtin" ? `[${item.source}] ` : "";
  const tagWidth = displayWidth(tag);
  const descWidth = Math.max(0, columns - nameWidth - tagWidth - 4);
  const desc = item.description ? truncateToWidth(item.description.replace(/\s+/g, " "), descWidth) : "";

  return (
    <Text wrap="truncate">
      <Text color={textColor} dimColor={dim}>{paddedName}</Text>
      {tag ? <Text dimColor>{tag}</Text> : null}
      <Text color={isSelected ? colors.suggestion : undefined} dimColor={dim}>{desc}</Text>
    </Text>
  );
});

/** `/` autocomplete popup — CC `PromptInputFooterSuggestions` port.
 *  Anchored to the bottom of the available space; selected row kept
 *  centred inside a max-6 scroll window. Adapts the existing
 *  CommandDef list to the SuggestionItem contract so the rows render
 *  through the same component. */
export const CommandMenu: FC<{ defs: CommandDef[]; selected: number }> = ({ defs, selected }) => {
  const { columns = 80, rows = 24 } = useTerminalSize();
  if (defs.length === 0) return null;

  const items: SuggestionItem[] = defs.map((d) => ({
    id: d.name,
    displayText: d.name,
    description: d.description,
    source: d.source,
  }));

  const maxColumnWidth = Math.max(...items.map((i) => stringWidth(i.displayText))) + 5;
  const maxVisible = Math.min(MAX_VISIBLE, Math.max(1, rows - 3));
  const startIndex = Math.max(0, Math.min(selected - Math.floor(maxVisible / 2), items.length - maxVisible));
  const endIndex = Math.min(startIndex + maxVisible, items.length);
  const visible = items.slice(startIndex, endIndex);

  return (
    <Box flexDirection="column" justifyContent="flex-end" paddingLeft={spacing.messageIndent}>
      {visible.map((item, i) => (
        <SuggestionItemRow
          key={item.id}
          item={item}
          maxColumnWidth={maxColumnWidth}
          isSelected={startIndex + i === selected}
        />
      ))}
    </Box>
  );
};