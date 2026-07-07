import React, { type FC } from "react";
import { LoadingPrimitive } from "@assistant-ui/react-ink";
import { colors, spinnerTypes, type SpinnerContext } from "../../design/tokens.js";

/** Per-context default colour so call sites usually only pass `context`. */
const DEFAULT_COLOR: Record<SpinnerContext, string> = {
  loader: colors.brand,
  tool: colors.tool,
  thinking: colors.thinking,
};

/** Themed cli-spinners frame animation. `context` picks a curated frame set
 *  (loader/tool/thinking) and its default colour; `type`/`color` override.
 *  Wraps `LoadingPrimitive.Spinner` (ink-spinner → cli-spinners) — no
 *  hand-rolled frames. Self-contained: no LoadingPrimitive.Root required. */
export const Spinner: FC<{
  context?: SpinnerContext;
  type?: string;
  color?: string;
  intervalMs?: number;
}> = ({ context = "tool", type, color, intervalMs }) => (
  <LoadingPrimitive.Spinner
    variant="spinner"
    type={(type ?? spinnerTypes[context]) as any}
    color={color ?? DEFAULT_COLOR[context]}
    intervalMs={intervalMs}
  />
);
