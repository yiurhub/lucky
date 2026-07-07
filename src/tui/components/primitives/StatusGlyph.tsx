import React, { type FC } from "react";
import { Text } from "ink";
import { Spinner } from "./Spinner.js";
import { colors, glyphs } from "../../design/tokens.js";

export type ToolStatus = "running" | "ok" | "error";

/** Status marker shared by tool cards and approval rows. Running = animated
 *  spinner; done = ✓ (green); error = ✗ (red). Combines a glyph WITH color so
 *  status is not colour-only (contrast + redundancy for readability). */
export const StatusGlyph: FC<{ status: ToolStatus }> = ({ status }) => {
  if (status === "running") return <Spinner />;
  const ok = status === "ok";
  return <Text color={ok ? colors.ok : colors.err}>{ok ? glyphs.ok : glyphs.err}</Text>;
};
