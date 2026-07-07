import React, { useState, type FC } from "react";
import { Text } from "ink";
import { useFrameLoop } from "../../anim/use-frame-loop.js";
import { colors, glyphs, caretBlinkMs } from "../../design/tokens.js";

/** Blinking block cursor anchored at the tail of streaming text. Toggles
 *  the caret glyph on the shared frame loop while `active`; renders
 *  nothing once the stream settles so a finished bubble leaves no trailing
 *  mark. Reusable animation atom (same family as Elapsed / StatusGlyph). */
export const LiveCaret: FC<{ active?: boolean }> = ({ active = true }) => {
  const [on, setOn] = useState(true);
  useFrameLoop(active, caretBlinkMs, () => setOn((v) => !v));
  if (!active || !on) return null;
  return <Text color={colors.brand}>{glyphs.caret}</Text>;
};
