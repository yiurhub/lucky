import React, { type FC } from "react";
import { Box, Text } from "ink";
import { toolMeta, toolDisplayLabel } from "@/agents/tools.js";
import { PLAN_APPROVE, PLAN_REJECT } from "@/agents/state.js";
import { colors, sizes, spacing } from "../design/tokens.js";
import { InterruptRenderer } from "./InterruptRenderer.js";
import { useInterruptActions, useSetInterruptActive } from "./InterruptProvider.js";
import { DiffBlock, FoldResult } from "./DiffView.js";
import { SubAgentCard } from "./SubAgentCard.js";
import { StatusGlyph, Elapsed, TreeBranch, type ToolStatus } from "./primitives/index.js";
import { setMode } from "../mode-store.js";

export const ToolCallCard: FC<{ part: any }> = ({ part }) => {
  const p = part;
  const { onResolve, resolvedIds, resolvedLabels, markResolved } = useInterruptActions();
  const setActive = useSetInterruptActive();
  const meta = toolMeta[p.toolName];
  const done = p.result !== undefined;

  const argLabel = toolDisplayLabel(p.toolName, p.args);

  // ── Interactive tool (ask) ──
  if (meta?.interactive) {
    const tcId = p.toolCallId as string;
    if (!done && resolvedIds.has(tcId)) {
      const label = resolvedLabels.get(tcId);
      return (
        <Box flexDirection="column" marginY={spacing.sectionGap}>
          <Text dimColor>ask</Text>
          <Text color={colors.ok} dimColor>{label ? `  chose: ${label}` : "  resolved"}</Text>
        </Box>
      );
    }
    if (!done) {
      const args = (p.args ?? {}) as Record<string, any>;
      const options: string[] = args.options ?? [];
      return (
        <InterruptRenderer
          data={{ type: "ask", message: args.message ?? "", options }}
          onResolve={(resolve) => {
            const lbl = resolve.type === "ask"
              ? resolve.value.custom ?? options[resolve.value.selected ?? 0] ?? ""
              : "resolved";
            // Plan-mode approval contract (labels defined by PLAN_APPROVE /
            // PLAN_REJECT so this stays in sync with the agent's prompt):
            // approve flips to execution mode for the next (resume) invoke;
            // reject stays in plan mode so the agent re-plans. Other ask
            // calls are unaffected.
            if (lbl === PLAN_APPROVE) setMode("default");
            else if (lbl === PLAN_REJECT) setMode("plan");
            markResolved(tcId, lbl);
            onResolve(resolve);
          }}
          onActiveChange={setActive}
        />
      );
    }
  }

  // ── Tool ──
  const status: ToolStatus = p.isError ? "error" : done ? "ok" : "running";
  const timing = (p as any)._timing as string | undefined;

  return (
    <Box flexDirection="column" marginBottom={spacing.sectionGap}>
      <Box flexDirection="row">
        <StatusGlyph status={status} />
        <Text color={colors.tool}> {p.toolName}</Text>
        {argLabel && <Text dimColor> {argLabel.slice(0, sizes.argLabelMax)}</Text>}
        {!done ? (
          <Elapsed active />
        ) : (
          meta?.timing && timing && <Text dimColor> {timing}</Text>
        )}
      </Box>
      {p.toolName === "task" ? (
        <SubAgentCard toolCallId={p.toolCallId} done={done} summary={done ? String(p.result ?? "") : undefined} />
      ) : done && (
        <TreeBranch>
          {p.isError ? (
            <Text color={colors.err}>{String(p.result)}</Text>
          ) : meta?.showDiff ? (
            <DiffBlock text={String(p.result)} />
          ) : (
            <FoldResult text={String(p.result)} />
          )}
        </TreeBranch>
      )}
    </Box>
  );
};
