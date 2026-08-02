import React, { type FC } from "react";
import { Text } from "ink";
import { useAnimationFrame } from "@/tui/hooks/use-animation-frame.js";
import { colors, glyphs } from "@/tui/design/tokens.js";

export type ToolStatus = "running" | "paused" | "ok" | "error";

/** CC `ToolUseLoader` parity: running = blinking ● (dim, riding the shared
 *  animation clock), paused = ⏸ (a tool interrupted for approval - static so
 *  it never reads as "still loading"), done = ● (green), error = ● (red).
 *  Combines a glyph WITH color so status is not colour-only - CC uses ● for
 *  every resolved state and distinguishes by colour, never a ✗. */
export const StatusGlyph: FC<{ status: ToolStatus }> = ({ status }) => {
  // Hook must run unconditionally; the blink value is only used for "running".
  const time = useAnimationFrame(500);
  if (status === "running") {
    const on = Math.floor(time / 500) % 2 === 0;
    return <Text dimColor>{on ? "●" : " "}</Text>;
  }
  if (status === "paused") return <Text color={colors.warn}>{glyphs.pause}</Text>;
  const ok = status === "ok";
  return <Text color={ok ? colors.ok : colors.err}>●</Text>;
};
