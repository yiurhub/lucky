import React, { type FC } from "react";
import { Text } from "ink";
import { colors } from "@/tui/design/tokens.js";
import type { AgentMode } from "@/agents/core/state.js";

/** CC permissionMode symbols/titles/colors (PermissionMode.ts). default renders
 *  no indicator; the other three show "<symbol> <title> on (shift+tab to cycle)". */
const MODE_META: Record<Exclude<AgentMode, "default">, { symbol: string; title: string; color: string }> = {
  plan: { symbol: "⏸", title: "plan mode", color: colors.planMode },
  "accept-edits": { symbol: "⏵⏵", title: "accept edits", color: colors.autoAccept },
  "bypass-permissions": { symbol: "⏵⏵", title: "bypass permissions", color: colors.ccError },
};

/** CC PromptInputFooterLeftSide — a dim hint row under the input border.
 *  - Empty input + no mode: "? for shortcuts"
 *  - Active mode: the mode indicator + "(shift+tab to cycle)"
 *  - Loading / paused for approval: "esc to interrupt"
 *  - User has typed text: "press enter to send"  (CC `SuppressHint` ↑
 *  context keeps the row useful — there's nothing else to show, and the
 *  explicit send/cancel keymap prevents the accidental-newline trap on
 *  long inputs). */
export const PromptHint: FC<{ suppress: boolean; loading: boolean; mode: AgentMode; composed: boolean; exitPending?: boolean }> = ({ exitPending, loading, mode, composed, suppress }) => {
  if (exitPending) return <Text dimColor>Press Ctrl-C again to exit</Text>;
  if (loading) return <Text dimColor>esc to interrupt</Text>;
  if (composed) return <Text dimColor>press enter to send · esc to cancel</Text>;
  if (suppress) return null;
  const meta = mode === "default" ? null : MODE_META[mode];
  if (meta) {
    return (
      <Text>
        <Text color={meta.color}>{meta.symbol} {meta.title} on</Text>
        <Text dimColor> (shift+tab to cycle)</Text>
      </Text>
    );
  }
  return <Text dimColor>? for shortcuts</Text>;
};