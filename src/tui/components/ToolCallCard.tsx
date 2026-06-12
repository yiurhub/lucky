import React, { type FC } from "react";
import { Box, Text } from "ink";
import { toolMeta } from "@/agents/tools.js";
import { colors, spacing } from "../design/tokens.js";
import { InterruptRenderer } from "./InterruptRenderer.js";
import { useInterruptActions, useSetInterruptActive } from "./InterruptProvider.js";
import { DiffBlock, FoldResult } from "./DiffView.js";

export const ToolCallCard: FC<{ part: any }> = ({ part }) => {
  const p = part;
  const { onResolve, resolvedIds, resolvedLabels, markResolved } = useInterruptActions();
  const setActive = useSetInterruptActive();
  const meta = toolMeta[p.toolName];
  const done = p.result !== undefined;

  // Argument label from display keys
  const argLabel = meta?.displayKeys
    ? meta.displayKeys.map((k: string) => String(((p.args ?? {}) as any)[k] ?? "")).filter(Boolean).join(" ")
    : "";

  // ── Interactive tool (ask_user) ──
  if (meta?.interactive) {
    const tcId = p.toolCallId as string;
    if (!done && resolvedIds.has(tcId)) {
      const label = resolvedLabels.get(tcId);
      return (
        <Box flexDirection="column" marginY={spacing.sectionGap}>
          <Text dimColor>ask_user</Text>
          <Text color={colors.tool.ok} dimColor>{label ? `  chose: ${label}` : "  resolved"}</Text>
        </Box>
      );
    }
    if (!done) {
      const args = (p.args ?? {}) as Record<string, any>;
      const options: string[] = args.options ?? [];
      return (
        <InterruptRenderer
          data={{ type: "ask_user", message: args.message ?? "", options }}
          onResolve={(resolve) => {
            const lbl = resolve.type === "ask_user"
              ? resolve.value.custom ?? options[resolve.value.selected ?? 0] ?? ""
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
  const statusColor = p.isError ? colors.tool.error : done ? colors.tool.ok : colors.tool.running;
  const statusText = p.isError ? "error" : done ? "ok" : "running…";

  return (
    <Box flexDirection="column">
      <Box>
        <Text dimColor>{p.toolName}</Text>
        <Text color={statusColor}> [{statusText}]</Text>
        {argLabel && <Text dimColor> {argLabel.slice(0, 80)}</Text>}
      </Box>
      {done && (
        <Box marginLeft={spacing.resultIndent} marginRight={spacing.resultIndent} flexDirection="column">
          {p.isError ? (
            <Text color={colors.tool.error}>{String(p.result)}</Text>
          ) : meta?.showDiff ? (
            <DiffBlock text={String(p.result)} />
          ) : (
            <FoldResult text={String(p.result)} />
          )}
          {meta?.timing && (p as any)._timing && (
            <Text dimColor>{(p as any)._timing}</Text>
          )}
        </Box>
      )}
    </Box>
  );
};
