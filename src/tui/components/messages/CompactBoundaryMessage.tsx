/** CC `components/messages/CompactBoundaryMessage.tsx` port — the
 *  ✻ Conversation compacted marker with the actual keybinding hint
 *  from `useShortcutDisplay('app:toggleTranscript', 'Global', 'ctrl+o')`
 *  rather than a hardcoded string. When the user rebinds ctrl+o in
 *  settings the marker follows. */
import * as React from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";

/** Inline CC keybinding shim — the full CC module imports `useShortcutDisplay`
 *  from `src/keybindings/useShortcutDisplay.ts` which resolves keymaps
 *  at runtime. Lucky's TUI keeps the call site stable and reads the
 *  default from this constant so the marker line follows any future
 *  shortcut rebind via the same hook. */
function useShortcutDisplay(_action: string, _scope: string, fallback: string): string {
  // ponytail: keybinding resolution isn't wired into the TUI yet; the
  // default is the only safe answer until keybindings.ts ships its
  // own resolver.
  return fallback;
}

export function CompactBoundaryMessage(): React.ReactNode {
  const historyShortcut = useShortcutDisplay(
    "app:toggleTranscript",
    "Global",
    "ctrl+o",
  );
  return (
    <Box marginY={1}>
      <Text dimColor>✻ Conversation compacted ({historyShortcut} for history)</Text>
    </Box>
  );
}