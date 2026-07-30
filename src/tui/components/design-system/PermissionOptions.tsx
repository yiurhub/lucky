import React, { type FC, type ReactNode } from "react";
import { Box, Text, useInput } from "ink";
import { colors, glyphs } from "@/tui/design/tokens.js";
import { useFocusNav } from "@/tui/hooks/use-focus-nav.js";

export interface PermissionOption {
  label: ReactNode;
  value: string;
  /** Extra single-char pickers (e.g. ["y","Y"]) beyond the 1-9 row shortcuts. */
  hotkeys?: string[];
}

/** CC `PermissionPrompt` option list: a keyboard-navigable single-select
 *  (↑/↓ + Enter) with optional 1-9 row shortcuts and per-option letter
 *  hotkeys, plus the "Esc to cancel" hint CC renders under every prompt.
 *  Owns only navigation/picking — the caller maps values to outcomes. */
export const PermissionOptions: FC<{
  options: PermissionOption[];
  prompt?: string;
  accent?: string;
  onSelect: (value: string) => void;
  onCancel: () => void;
}> = ({ options, prompt, accent = colors.permission, onSelect, onCancel }) => {
  const [focusIdx] = useFocusNav(options.length);

  useInput(
    (char, key) => {
      if (key.escape) { onCancel(); return; }
      if (key.return) { onSelect(options[focusIdx].value); return; }
      if (char >= "1" && char <= "9") {
        const n = Number(char) - 1;
        if (n < options.length) { onSelect(options[n].value); return; }
      }
      for (const opt of options) {
        if (opt.hotkeys?.includes(char)) { onSelect(opt.value); return; }
      }
    },
    { isActive: true },
  );

  return (
    <>
      {prompt ? <Text>{prompt}</Text> : null}
      {options.map((opt, i) => (
        <Box key={opt.value}>
          <Text color={i === focusIdx ? accent : undefined}>
            {i === focusIdx ? `${glyphs.select} ` : "  "}{opt.label}
          </Text>
        </Box>
      ))}
      <Box marginTop={1}>
        <Text dimColor>Esc to cancel</Text>
      </Box>
    </>
  );
};
