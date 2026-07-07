import React, { useState, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { colors, glyphs, spacing } from "../../design/tokens.js";
import { useFocusNav } from "../../hooks/use-focus-nav.js";

/** Reusable keyboard-navigable single-select list with an optional "write your
 *  own" custom-input row. ↑/↓ move focus (delegated to `useFocusNav`); 1-9
 *  jump; Enter or Tab picks. The custom row (when `allowCustom`) takes text
 *  focus on ↓-at-bottom / Tab, submits on Enter, returns on ↑/Esc when empty.
 *  Drives the `ask` interrupt and any future "pick one" UI. */
export const SelectList: FC<{
  options: string[];
  onSelect: (value: { selected?: number; custom?: string }) => void;
  allowCustom?: boolean;
}> = ({ options, onSelect, allowCustom = true }) => {
  const [customText, setCustomText] = useState("");
  const [focus, setFocus] = useState<"options" | "input">("options");
  const [idx] = useFocusNav(options.length, {
    enabled: focus === "options",
    onDownAtBottom: () => {
      if (allowCustom) setFocus("input");
    },
  });

  useInput(
    (char, key) => {
      if (focus === "input") {
        if (key.return) {
          if (customText.trim()) onSelect({ custom: customText.trim() });
          return;
        }
        if (key.escape || (key.upArrow && !customText)) { setFocus("options"); return; }
        if (key.backspace || key.delete) { setCustomText((t) => t.slice(0, -1)); return; }
        if (char && !key.ctrl && !key.meta) setCustomText((t) => t + char);
        return;
      }
      if (key.tab) { if (allowCustom) setFocus("input"); return; }
      if (key.return) { onSelect({ selected: idx }); return; }
      if (char >= "1" && char <= "9") {
        const n = Number(char) - 1;
        if (n < options.length) onSelect({ selected: n });
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" paddingLeft={1}>
      {options.map((opt, i) => (
        <Box key={i}>
          <Text dimColor>[{i + 1}] </Text>
          <Text color={focus === "options" && i === idx ? colors.brand : undefined}>
            {focus === "options" && i === idx ? `${glyphs.select} ` : ""}{opt}
          </Text>
        </Box>
      ))}
      {allowCustom && (
        <Box>
          <Text dimColor>[{options.length + 1}] </Text>
          <Text color={focus === "input" ? colors.brand : undefined}>
            {focus === "input" ? `${glyphs.select} ${customText || "_"}` : "write your own..."}
          </Text>
        </Box>
      )}
      <Box marginTop={spacing.sectionGap}>
        <Text dimColor>
          {focus === "input" ? "Enter=submit  ↑/Esc=back" : "↑↓=navigate  1-9=select"}
        </Text>
      </Box>
    </Box>
  );
};
