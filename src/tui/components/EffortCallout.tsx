import React, { useCallback, useEffect, useRef, type FC } from "react";
import { Box, Text } from "ink";
import { effortLevelToSymbol, type EffortLevel } from "@/agents/runtime/effort.js";
import { loadConfig } from "@/config/index.js";
import { PermissionDialog } from "./permissions/PermissionDialog.js";
import { Select } from "./permissions/CustomSelect/select.js";

/** CC `EffortCallout.tsx` port: a one-time dialog recommending medium effort,
 *  shown on REPL startup when the session model is Opus-4.6-class (CC
 *  `shouldShowEffortCallout` matches the model string; the subscription-tier
 *  and GrowthBook gating is CC infra and dropped — lucky's copy is the CC
 *  default config verbatim minus the ultrathink sentence, which lucky has
 *  no feature for). 30s auto-dismiss; selecting writes the session effort,
 *  dismissing marks the config flag so it never re-shows. Options never
 *  include the lucky default (max), so every selection is a real write. */
const AUTO_DISMISS_MS = 30_000;

/** CC `shouldShowEffortCallout`: only for Opus-4.6-class models, unless the
 *  one-time dismissal was already recorded. CC's brand-new-user and
 *  subscription gates are CC infra (the callout there explains a default
 *  change; lucky has no default change and no tiers). */
export function shouldShowEffortCallout(modelId: string | undefined): boolean {
  if (!modelId || !modelId.toLowerCase().includes("opus-4-6")) return false;
  return !loadConfig().effortCalloutDismissed;
}

const OPTIONS: Array<{ label: React.ReactNode; value: EffortLevel }> = [
  { label: `${effortLevelToSymbol("medium")} Medium (recommended)`, value: "medium" },
  { label: `${effortLevelToSymbol("high")} High`, value: "high" },
  { label: `${effortLevelToSymbol("low")} Low`, value: "low" },
];

export const EffortCallout: FC<{
  sessionId: string;
  onDone: (selection: EffortLevel | "dismiss") => void;
}> = ({ sessionId, onDone }) => {
  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; });

  const handleCancel = useCallback(() => onDoneRef.current("dismiss"), []);
  useEffect(() => {
    const t = setTimeout(handleCancel, AUTO_DISMISS_MS);
    return () => clearTimeout(t);
  }, [handleCancel]);

  const handleSelect = useCallback((value: string) => {
    void (async () => {
      const { setSessionEffort } = await import("@/services/session/config.js");
      await setSessionEffort(sessionId, value);
      onDoneRef.current(value as EffortLevel);
    })();
  }, [sessionId]);

  return (
    <PermissionDialog title="We recommend medium effort for Opus">
      <Box flexDirection="column" paddingX={2} paddingY={1}>
        <Text dimColor>
          Effort determines how long the model thinks for when completing your task. We
          recommend medium effort for most tasks to balance speed and intelligence.
        </Text>
        <Box marginY={1}>
          <Text dimColor>
            {effortLevelToSymbol("low")} low · {effortLevelToSymbol("medium")} medium ·{" "}
            {effortLevelToSymbol("high")} high
          </Text>
        </Box>
        <Select options={OPTIONS} onChange={handleSelect} onCancel={handleCancel} />
      </Box>
    </PermissionDialog>
  );
};
