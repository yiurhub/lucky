/** CC `components/messages/AssistantToolUseMessage.tsx` + `FileEditToolUpdatedMessage.tsx`
 *  + `FileWriteToolUI.tsx` + `FileReadToolUI.tsx` verbatim port — the per-tool
 *  result body that drives the diff rendering. Each tool result renders
 *  inside `<MessageResponse>` so the `⎿` gutter appears once.
 *  Diff falls through `<StructuredDiffList>` → `<StructuredDiff>` →
 *  `<StructuredDiffFallback>` (Rust NAPI binary absent in Lucky). */
import React, { type FC, useMemo } from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { useWindowSize } from "ink";
import { parsePatch, type StructuredPatchHunk } from "diff";
import { InteractiveType, toolMeta, toolDisplayLabel } from "@/agents/core/tool-registry.js";
import { colors, sizes, spacing } from "@/tui/design/tokens.js";
import { BLACK_CIRCLE } from "@/tui/design/figures.js";
import { useExpandShellOutput } from "@/tui/stores/expand-store.js";
import { OutputLine } from "./shell/OutputLine.js";
import { InterruptRenderer } from "./InterruptRenderer.js";
import { useInterruptActions, useSetInterruptActive, useInterruptActive, useSetAskInFlight, useInterruptData } from "./InterruptProvider.js";
import { MessageResponse } from "./MessageResponse.js";
import { StructuredDiffList } from "./StructuredDiff/StructuredDiffList.js";
import { SubAgentCard } from "./SubAgentCard.js";
import { StatusGlyph, TreeBranch, type ToolStatus } from "./design-system/index.js";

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
 *  `max(20, columns - 12)` (CC's own value). Flat - no border, same as CC. */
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

/** Parses the ask tool's LLM-facing result string — `"question"\n  "answer"`
 *  blocks, unanswered questions shown as `(no answer)` — into [q,a] pairs. The
 *  format is the ask tool's stable contract (tools.ts); both sides must agree. */
function parseAskAnswers(result: string): Array<[string, string]> {
  const lines = result.split("\n");
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i < lines.length; i++) {
    const qm = lines[i]?.match(/^"(.*)"$/);
    if (!qm) continue;
    const next = lines[i + 1] ?? "";
    const am = next.match(/^\s+"(.*)"$/) ?? next.match(/^\s+\(([^)]*)\)$/);
    pairs.push([qm[1], am ? am[1] : ""]);
    i++;
  }
  return pairs;
}

/** CC `AskUserQuestionTool.tsx:AskUserQuestionResultMessage` port —
 *  `● User answered Claude's questions:` header, then one dim `· q → a` line
 *  per answered question. */
const AskResult: FC<{ result: string }> = ({ result }) => {
  const pairs = useMemo(() => parseAskAnswers(result), [result]);
  // CC `AskUserQuestionResultMessage` parity: the `● User answered Claude's
  // questions:` header is a top-level row (● gutter outside the ⎿ tree, like
  // an assistant text message), and the q→a pairs sit inside MessageResponse
  // in `inactive` color — not dimColor, not inside the ● row.
  return (
    <Box flexDirection="column" marginTop={spacing.sectionGap}>
      <Box flexDirection="row">
        <Text color={colors.text}>{BLACK_CIRCLE} </Text>
        <Text>User answered Claude's questions:</Text>
      </Box>
      <MessageResponse>
        <Box flexDirection="column">
          {pairs.map(([q, a], i) => (
            <Text key={i} color={colors.inactive}>· {q} → {a}</Text>
          ))}
        </Box>
      </MessageResponse>
    </Box>
  );
};

/** CC `BashTool/BashToolResultMessage.tsx` port — stdout/stderr via
 *  <OutputLine> (folded, ctrl+o to expand), the trailing exit-code/signal
 *  trailer as its own dim line, "(No output)" / "Done" for empty bodies, and
 *  a background-task note. lucky's bash merges stdout+stderr into one string,
 *  so a nonzero exit (trailer present) tints the whole body red — stderr
 *  usually dominates a failed run. */
const BashResult: FC<{ result: string; timing?: string }> = ({ result, timing }) => {
  const { body, trailer, failed } = useMemo(() => {
    const tm = result.match(/\n\[([^\]]+)\]$/);
    const tr = tm?.[1] ?? "";
    const b = (tm ? result.slice(0, tm.index) : result).trimEnd();
    // The tool only appends `exit code:` when it is nonzero, so its mere
    // presence marks a failed run.
    return { body: b, trailer: tr, failed: tr.startsWith("exit code") };
  }, [result]);

  if (result === "(no output)") {
    return (
      <MessageResponse height={1}>
        <Text dimColor>(No output)</Text>
      </MessageResponse>
    );
  }
  if (result.startsWith("[BACKGROUND]")) {
    return (
      <MessageResponse height={1}>
        <Text dimColor>Running in the background (↓ to manage)</Text>
      </MessageResponse>
    );
  }
  // CC ShellProgressMessage parity: output body, then a status row carrying
  // the exit-code trailer + `(elapsed)` — both dimColor, gap=1, inside the
  // MessageResponse tree. Other tools don't show per-call duration.
  return (
    <Box flexDirection="column">
      {body ? (
        <OutputLine content={body} isError={failed} />
      ) : (
        <MessageResponse height={1}>
          <Text dimColor>{failed ? "Done" : "(No output)"}</Text>
        </MessageResponse>
      )}
      {(trailer || timing) && (
        <MessageResponse>
          <Box flexDirection="row" gap={1}>
            {trailer && <Text dimColor>{trailer}</Text>}
            {timing && <Text dimColor>({timing})</Text>}
          </Box>
        </MessageResponse>
      )}
    </Box>
  );
};

/** CC `FallbackToolUseErrorMessage.tsx` port — normalises the error string
 *  (prefix `Error:` unless it already reads that way; collapse
 *  InputValidationError; unwrap lucky's `Tool error:`), renders it red folded
 *  at 10 lines with a "(ctrl+o to see all)" hint. */
const ErrorResult: FC<{ result: string }> = ({ result }) => {
  const text = useMemo(() => {
    let err = result.trim();
    if (err.includes("InputValidationError: ")) err = "Invalid tool parameters";
    else if (err.startsWith("Tool error: ")) err = "Error: " + err.slice("Tool error: ".length);
    else if (!/^(Error|Cancelled): /.test(err)) err = `Error: ${err}`;
    return err;
  }, [result]);
  return <OutputLine content={text} isError maxLines={10} expandLabel="to see all" />;
};

/** CC `GrepTool/UI.tsx:SearchResultSummary` port — "Found N file(s)" for a
 *  path list, "Found N line(s)" for content matches (path:line:…), with a
 *  ctrl+o hint that lists the full result when expanded. Tool-level error
 *  strings ("Error:", "rg error:") render as a dim one-liner instead of being
 *  miscounted as results. */
const SearchResult: FC<{ result: string }> = ({ result }) => {
  const expanded = useExpandShellOutput();
  const view = useMemo(() => {
    const trimmed = result.trim();
    if (!trimmed || trimmed === "No files matched." || trimmed.startsWith("No matches")) {
      return { kind: "empty" as const };
    }
    if (trimmed.startsWith("Error:") || trimmed.startsWith("rg error:")) {
      return { kind: "err" as const, text: trimmed };
    }
    const lines = trimmed.split("\n");
    const isContent = lines.length > 0 && lines.every((l) => /^\S+:\d+/.test(l));
    return {
      kind: "found" as const,
      count: lines.length,
      label: isContent ? "lines" : "files",
      content: trimmed,
    };
  }, [result]);

  if (view.kind === "empty") {
    return (
      <MessageResponse height={1}>
        <Text dimColor>No matches</Text>
      </MessageResponse>
    );
  }
  if (view.kind === "err") {
    return (
      <MessageResponse>
        <Text color={colors.err}>{view.text}</Text>
      </MessageResponse>
    );
  }
  return (
    <Box flexDirection="column">
      <MessageResponse height={1}>
        <Text>
          Found <Text bold>{view.count} </Text>
          {view.count === 1 ? view.label.slice(0, -1) : view.label}
          {view.count > 0 && <Text dimColor> (ctrl+o to expand)</Text>}
        </Text>
      </MessageResponse>
      {expanded && (
        <MessageResponse>
          <Text>{view.content}</Text>
        </MessageResponse>
      )}
    </Box>
  );
};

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
    case "grep":
    case "glob":
      return "Search";
    case "ask":
      return "Ask";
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
  // Bash surfaces a nonzero exit only inside its result trailer; mirror CC's
  // returnCodeInterpretation by flipping the status glyph to ✗.
  const bashFailed = p.toolName === "bash" && done && /\n\[exit code:/.test(String(p.result));
  const status: ToolStatus = p.isError || bashFailed
    ? "error"
    : done
      ? "ok"
      : interruptActive
        ? "paused"
        : "running";

  return (
    <Box flexDirection="column" marginTop={spacing.sectionGap}>
      <Box flexDirection="row" flexWrap="nowrap">
        <StatusGlyph status={status} />
        <Text bold> {displayName(p.toolName)}</Text>
        {argLabel && <Text>({argLabel.slice(0, sizes.argLabelMax)})</Text>}
      </Box>
      {p.toolName === "subagent" ? (
        <SubAgentCard toolCallId={p.toolCallId} done={done} summary={done ? String(p.result ?? "") : undefined} />
      ) : (
        done &&
        (p.isError ? (
          <ErrorResult result={String(p.result)} />
        ) : p.toolName === "bash" ? (
          <BashResult result={String(p.result)} timing={(p as any)._timing} />
        ) : p.toolName === "grep" || p.toolName === "glob" ? (
          <SearchResult result={String(p.result)} />
        ) : p.toolName === "ask" ? (
          <AskResult result={String(p.result)} />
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