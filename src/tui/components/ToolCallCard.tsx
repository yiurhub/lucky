/** CC `components/messages/AssistantToolUseMessage.tsx` + `FileEditToolUpdatedMessage.tsx`
 *  + `FileWriteToolUI.tsx` + `FileReadToolUI.tsx` verbatim port — the per-tool
 *  result body that drives the diff rendering. Each tool result renders
 *  inside `<MessageResponse>` so the `⎿` gutter appears once.
 *  Diff falls through `<StructuredDiffList>` → `<StructuredDiff>` →
 *  `<StructuredDiffFallback>` (Rust NAPI binary absent in Lucky). */
import React, { type FC, useMemo } from "react";
import { Box, Text, useWindowSize } from "ink";
import { parsePatch, type StructuredPatchHunk } from "diff";
import { InteractiveType, toolMeta, toolDisplayLabel } from "@/agents/tools.js";
import { colors, sizes, spacing } from "../design/tokens.js";
import { InterruptRenderer } from "./InterruptRenderer.js";
import { useInterruptActions, useSetInterruptActive, useInterruptActive, useSetAskInFlight, useInterruptData } from "./InterruptProvider.js";
import { MessageResponse } from "./MessageResponse.js";
import { StructuredDiffList } from "./StructuredDiff/StructuredDiffList.js";
import { SubAgentCard } from "./SubAgentCard.js";
import { StatusGlyph, Elapsed, TreeBranch, type ToolStatus } from "./design-system/index.js";

/** CC `tools/FileWriteTool/UI.tsx:countLines` verbatim — trailing EOL is
 *  treated as a terminator, not a new line. EOL is `\n` (not `os.EOL`)
 *  because model output uses LF regardless of platform. */
function countLines(content: string): number {
  const parts = content.split("\n");
  return content.endsWith("\n") ? parts.length - 1 : parts.length;
}

/** CC `FileWriteTool/UI.tsx:renderToolResultMessage` verbatim port.
 *  Uses the SAME diff rendering as EditResult: parsePatch → StructuredDiffList.
 *  When overwriting, the write result text contains a unified diff.
 *  For new files (no diff), shows truncated content. */
const WriteResult: FC<{ result: string; args: any }> = ({ result, args }) => {
  const { columns } = useWindowSize();
  const filePath = String(args?.file_path ?? args?.path ?? "");
  const content = String(args?.content ?? "");
  const numLines = countLines(content);

  const files = useMemo(() => {
    try {
      const diffStart = result.indexOf("--- a/");
      const diffText = diffStart >= 0 ? result.slice(diffStart) : "";
      if (!diffText.trim()) return [];
      return parsePatch(diffText);
    } catch { return []; }
  }, [result]);
  const hunks: StructuredPatchHunk[] = files[0]?.hunks ?? [];
  const numAdditions = hunks.reduce(
    (acc, h) => acc + (h.lines ?? []).filter((l) => l.startsWith("+") && !l.startsWith("+++")).length, 0,
  );
  const numRemovals = hunks.reduce(
    (acc, h) => acc + (h.lines ?? []).filter((l) => l.startsWith("-") && !l.startsWith("---")).length, 0,
  );
  const hasDiff = numAdditions > 0 || numRemovals > 0;

  return (
    <MessageResponse>
      <Box flexDirection="column">
        <Text>
          Wrote <Text bold>{numLines}</Text> {numLines === 1 ? "line" : "lines"} to <Text bold>{filePath}</Text>
        </Text>
        {hasDiff ? (
          <Box flexDirection="column">
            <Text>
              {numAdditions > 0 && (<>Added <Text bold>{numAdditions}</Text> {numAdditions > 1 ? "lines" : "line"}</>)}
              {numAdditions > 0 && numRemovals > 0 ? ", " : null}
              {numRemovals > 0 && (<>{numAdditions === 0 ? "R" : "r"}emoved <Text bold>{numRemovals}</Text> {numRemovals > 1 ? "lines" : "line"}</>)}
            </Text>
            <StructuredDiffList
              hunks={hunks}
              dim={false}
              width={Math.max(20, (columns ?? 80) - 12)}
              filePath={filePath}
              firstLine={null}
            />
          </Box>
        ) : (
          <>
            <Text>{content.split("\n").slice(0, 10).join("\n") || "(No content)"}</Text>
            {numLines > 10 && (
              <Text dimColor>… +{numLines - 10} {numLines - 10 === 1 ? "line" : "lines"}</Text>
            )}
          </>
        )}
      </Box>
    </MessageResponse>
  );
};

/** CC `FileEditToolUpdatedMessage.tsx` verbatim port — summary line
 *  `Added N, removed N` followed by `StructuredDiffList` at width
 *  `max(20, columns - 12)`. The `12` accounts for the MessageResponse
 *  indent (`  ⎿  ` = 5 chars) + diff frame padding. */
const EditResult: FC<{ result: string }> = ({ result }) => {
  const { columns } = useWindowSize();
  const files = useMemo(() => {
    try {
      const diffStart = result.indexOf("--- a/");
      const diffText = diffStart >= 0 ? result.slice(diffStart) : "";
      if (!diffText.trim()) return [];
      return parsePatch(diffText);
    } catch {
      return [];
    }
  }, [result]);
  const hunks: StructuredPatchHunk[] = files[0]?.hunks ?? [];
  const filePath = files[0]?.newFileName?.replace(/^b\//, "") ?? files[0]?.oldFileName?.replace(/^a\//, "") ?? "";
  const numAdditions = hunks.reduce(
    (acc, h) => acc + (h.lines ?? []).filter((l) => l.startsWith("+") && !l.startsWith("+++")).length,
    0,
  );
  const numRemovals = hunks.reduce(
    (acc, h) => acc + (h.lines ?? []).filter((l) => l.startsWith("-") && !l.startsWith("---")).length,
    0,
  );
  if (numAdditions === 0 && numRemovals === 0) return null;
  return (
    <MessageResponse>
      <Box flexDirection="column">
        <Text>
          {numAdditions > 0 && (
            <>Added <Text bold>{numAdditions}</Text> {numAdditions > 1 ? "lines" : "line"}</>
          )}
          {numAdditions > 0 && numRemovals > 0 ? ", " : null}
          {numRemovals > 0 && (
            <>
              {numAdditions === 0 ? "R" : "r"}emoved <Text bold>{numRemovals}</Text>{" "}
              {numRemovals > 1 ? "lines" : "line"}
            </>
          )}
        </Text>
        <StructuredDiffList
          hunks={hunks}
          dim={false}
          width={Math.max(20, (columns ?? 80) - 12)}
          filePath={filePath}
          firstLine={null}
        />
      </Box>
    </MessageResponse>
  );
};

/** CC `FileReadTool` result verbatim — "Read N lines" (single line). */
const ReadResult: FC<{ result: string }> = ({ result }) => {
  const numLines = result ? result.split("\n").length : 0;
  return (
    <MessageResponse>
      <Text>
        Read <Text bold>{numLines}</Text> {numLines === 1 ? "line" : "lines"}
      </Text>
    </MessageResponse>
  );
};

/** Generic tool result — folds raw text via TreeBranch. */
const GenericResult: FC<{ result: string }> = ({ result }) => (
  <TreeBranch>
    <Text>{result}</Text>
  </TreeBranch>
);

/** Map internal tool name to CC's user-facing name. CC's
 *  `tool.userFacingName(input)` lives on the Tool class; Lucky has no
 *  singletons so the mapping is inline. */
function displayName(toolName: string): string {
  switch (toolName) {
    case "edit":
    case "update":
      return "Update";
    case "write":
      return "Write";
    case "read":
      return "Read";
    case "bash":
      return "Bash";
    default:
      return toolName;
  }
}

export const ToolCallCard: FC<{
  part: {
    toolCallId: string;
    toolName: string;
    args?: Record<string, unknown>;
    result?: unknown;
    isError?: boolean;
  };
}> = ({ part: p }) => {
  const { onResolve, resolvedIds, resolvedLabels, markResolved } = useInterruptActions();
  const setActive = useSetInterruptActive();
  const setAskInFlight = useSetAskInFlight();
  const interruptData = useInterruptData();
  const interruptActive = useInterruptActive();
  const meta = toolMeta[p.toolName];
  const done = p.result !== undefined;

  const argLabel = toolDisplayLabel(p.toolName, p.args);

  // Interactive (ask) — key by toolCallId so React mounts a fresh instance per
  // interrupt, preventing the previous ask's resolved state from leaking.
  if (meta?.interactive === InteractiveType.Ask) {
    const tcId = p.toolCallId;
    if (!done && resolvedIds.has(tcId)) {
      const label = resolvedLabels.get(tcId);
      return (
        <Box flexDirection="column" marginY={spacing.sectionGap}>
          <Text dimColor>ask</Text>
          <Text color={colors.ok} dimColor>
            {label ? `  chose: ${label}` : "  resolved"}
          </Text>
        </Box>
      );
    }
    if (!done) {
      const args = (p.args ?? {}) as Record<string, any>;
      const questions = Array.isArray(args.questions) ? args.questions : [];
      return (
        <InterruptRenderer
          key={`interrupt-${tcId}`}
          data={{ type: "ask", questions }}
          onResolve={(resolve) => {
            const lbl =
              resolve.type === "ask"
                ? Object.values(resolve.value.answers)[0] ?? "answered"
                : "resolved";
            markResolved(tcId, lbl);
            setActive(false);
            setAskInFlight(false);
            onResolve(resolve);
          }}
          onMount={() => setAskInFlight(true)}
          onActiveChange={setActive}
        />
      );
    }
  }

  // Interactive (tool approval) — CC parity: render the permission request
  // inline in the tool card. This bypasses GlobalInterrupt's separate render
  // path entirely, so approval shows up regardless of any React/Ink batching
  // issues with the external setInterruptDataGlobal path. The interrupt data
  // comes from InterruptProvider's context (set by the async generator).
  if (meta?.interactive === InteractiveType.ToolApproval && !done) {
    const tcId = p.toolCallId;
    if (!resolvedIds.has(tcId) && interruptData?.type === "tool_approval" && interruptData.approvals.some((a) => a.toolCallId === tcId)) {
      return (
        <InterruptRenderer
          key={`interrupt-${tcId}`}
          data={interruptData}
          onResolve={(resolve) => {
            markResolved(tcId, resolve.type === "tool_approval" && resolve.value.behavior === "allow" ? "approved" : "rejected");
            setActive(false);
            onResolve(resolve);
          }}
          onActiveChange={setActive}
        />
      );
    }
  }

  if (p.toolName === "exit_plan_mode" && !done) return null;
  const status: ToolStatus = p.isError
    ? "error"
    : done
      ? "ok"
      : interruptActive
        ? "paused"
        : "running";

  return (
    <Box flexDirection="column" marginBottom={spacing.sectionGap}>
      <Box flexDirection="row">
        <StatusGlyph status={status} />
        <Text> {displayName(p.toolName)}</Text>
        {argLabel && <Text dimColor>({argLabel.slice(0, sizes.argLabelMax)})</Text>}
        {!done ? (
          interruptActive ? (
            <Text dimColor> awaiting approval</Text>
          ) : (
            <Elapsed active />
          )
        ) : (
          meta?.timing && p.result !== undefined && (
            <Text dimColor> {String((p as any)._timing ?? "")}</Text>
          )
        )}
      </Box>
      {p.toolName === "subagent" ? (
        <SubAgentCard toolCallId={p.toolCallId} done={done} summary={done ? String(p.result ?? "") : undefined} />
      ) : (
        done &&
        (p.isError ? (
          <TreeBranch>
            <Text color={colors.err}>{String(p.result)}</Text>
          </TreeBranch>
        ) : p.toolName === "write" ? (
          <WriteResult result={String(p.result)} args={p.args} />
        ) : p.toolName === "edit" || p.toolName === "update" ? (
          <EditResult result={String(p.result)} />
        ) : p.toolName === "read" ? (
          <ReadResult result={String(p.result)} />
        ) : (
          <GenericResult result={String(p.result)} />
        ))
      )}
    </Box>
  );
};