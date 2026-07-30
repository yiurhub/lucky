import React, { type FC } from "react";
import { Text } from "ink";
import { useElapsed } from "@/tui/components/Spinner/use-elapsed.js";

const format = (s: number): string => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);

/** Per-component dim elapsed timer ("3s"). Self-contained (mount-based) — for
 *  the global assistant timer use `LoadingPrimitive.ElapsedTime`, which is
 *  thread-scoped. Renders nothing while inactive. */
export const Elapsed: FC<{ active: boolean; since?: number }> = ({ active, since }) => {
  const s = useElapsed(active, since);
  if (!active) return null;
  return <Text dimColor> {format(s)}</Text>;
};
