import React, { type FC } from "react";
import { Text } from "ink";
import { Spinner } from "../Spinner/Spinner.js";
import { colors, glyphs } from "../../design/tokens.js";

export type ToolStatus = "running" | "paused" | "ok" | "error";

/** Status marker shared by tool cards and approval rows. Running = animated
 *  spinner; paused = ⏸ (a tool that interrupted for approval — static, so it
 *  never reads as "still loading"); done = ✓ (green); error = ✗ (red).
 *  Combines a glyph WITH color so status is not colour-only. */
export const StatusGlyph: FC<{ status: ToolStatus }> = ({ status }) => {
  if (status === "running") return <Spinner />;
  if (status === "paused") return <Text color={colors.warn}>{glyphs.pause}</Text>;
  const ok = status === "ok";
  return <Text color={ok ? colors.ok : colors.err}>{ok ? glyphs.ok : glyphs.err}</Text>;
};
