import React, { type FC } from "react";
import { Box, Text } from "ink";
import { toolMeta, toolDisplayLabel } from "@/agents/tools.js";
import { colors, sizes, spacing } from "../design/tokens.js";
import { InterruptRenderer } from "./InterruptRenderer.js";
import { useInterruptActions, useSetInterruptActive, useInterruptActive } from "./InterruptProvider.js";
import { ResultDiff, FoldResult } from "./DiffView.js";
import { SubAgentCard } from "./SubAgentCard.js";
import { StatusGlyph, Elapsed, TreeBranch, type ToolStatus } from "./design-system/index.js";

export const ToolCallCard: FC<{ part: any }> = ({ part }) => {
  const p = part;
  const { onResolve, resolvedIds, resolvedLabels, markResolved } = useInterruptActions();
  const setActive = useSetInterruptActive();
  const interruptActive = useInterruptActive();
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
      // CC AskUserQuestion parity: the tool's args always carry
      // `questions: [...]` verbatim — pass through unchanged.
      const questions = Array.isArray(args.questions) ? args.questions : [];
      return (
        <InterruptRenderer
          data={{ type: "ask", questions }}
          onResolve={(resolve) => {
            const lbl = resolve.type === "ask"
              ? Object.values(resolve.value.answers)[0] ?? "answered"
              : "resolved";
            markResolved(tcId, lbl);
            onResolve(resolve);
          }}
          onActiveChange={setActive}
        />
      );
    }
  }

  // ── Tool ──
  // A tool that interrupted for approval is NOT still running — surface it as
  // paused (⏸) so the card never reads as "loading" while it waits on the
  // user. exit_plan_mode is the exception: the global interrupt renders it as a
  // dedicated plan-review surface (plan body + accept keys), so the tool card
  // is suppressed while paused to avoid stacking two surfaces — a single ✓
  // confirmation line shows once it's resolved.
  if (p.toolName === "exit_plan_mode" && !done) return null;
  const status: ToolStatus = p.isError ? "error" : done ? "ok" : interruptActive ? "paused" : "running";
  const timing = (p as any)._timing as string | undefined;

  return (
    <Box flexDirection="column" marginBottom={spacing.sectionGap}>
      <Box flexDirection="row">
        <StatusGlyph status={status} />
        <Text color={colors.tool}> {p.toolName}</Text>
        {argLabel && <Text dimColor> {argLabel.slice(0, sizes.argLabelMax)}</Text>}
        {!done ? (
          interruptActive
            ? <Text dimColor> awaiting approval</Text>
            : <Elapsed active />
        ) : (
          meta?.timing && timing && <Text dimColor> {timing}</Text>
        )}
      </Box>
      {p.toolName === "subagent" ? (
        <SubAgentCard toolCallId={p.toolCallId} done={done} summary={done ? String(p.result ?? "") : undefined} />
      ) : done && (
        <TreeBranch>
          {p.isError ? (
            <Text color={colors.err}>{String(p.result)}</Text>
          ) : meta?.showDiff && !p.skipDiff ? (
            <ResultDiff text={String(p.result)} />
          ) : (
            <FoldResult text={String(p.result)} />
          )}
        </TreeBranch>
      )}
    </Box>
  );
};
