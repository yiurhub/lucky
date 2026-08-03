import React, { type FC } from "react";
import { Text } from "ink";
import { useAnimationFrame } from "@/tui/hooks/use-animation-frame.js";
import { colors, glyphs } from "@/tui/design/tokens.js";

export type ToolStatus = "running" | "paused" | "ok" | "error";

/** CC `ToolUseLoader` parity: running = blinking ● (dim, riding the shared
 *  animation clock), paused = static dim ● (CC queued state — a tool awaiting
 *  its turn while a permission/ask prompt is up), done = ● (green), error =
 *  ● (red). CC's loader has no pause glyph — queued and executing both render
 *  ●, distinguished only by blink. */
export const StatusGlyph: FC<{ status: ToolStatus }> = ({ status }) => {
  // Hook must run unconditionally; the blink value is only used for "running".
  const time = useAnimationFrame(500);
  if (status === "running") {
    const on = Math.floor(time / 500) % 2 === 0;
    return <Text dimColor>{on ? "●" : " "}</Text>;
  }
  if (status === "paused") return <Text dimColor>●</Text>;
  const ok = status === "ok";
  return <Text color={ok ? colors.ok : colors.err}>●</Text>;
};
