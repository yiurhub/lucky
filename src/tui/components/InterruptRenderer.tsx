import { useEffect, useMemo, type FC } from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { useWindowSize } from "ink";
import { parsePatch, type StructuredPatchHunk } from "diff";
import { spacing, dashedBorder } from "@/tui/design/tokens.js";
import { AskUserQuestionPermissionRequest } from "./permissions/AskUserQuestionPermissionRequest/AskUserQuestionPermissionRequest.js";
import { PermissionRequest } from "./permissions/PermissionRequest.js";
import { makePermissionRequestProps } from "./permissions/adapter.js";
import { StructuredDiffList } from "./StructuredDiff/StructuredDiffList.js";
import type { InterruptRendererProps } from "./InterruptProvider.js";

/** Shared diff rendering — CC `FileWriteToolUI.tsx`/`FileEditToolUI.tsx`
 *  verbatim shape. One component, used by approval preview (InterruptRenderer)
 *  AND post-execution result (ToolCallCard WriteResult/EditResult). Same
 *  patch parsing, same gutter width, same spacing — no duplicate renderer.
 *  Approval places the diff at the same content-start column as the result
 *  card (`<MessageResponse>` renders `  ⎿  ` = 5 cols), so both surfaces
 *  read as one continuous diff in the transcript. No `⎿` gutter here — the
 *  tool hasn't run yet, CC keeps the pre-execution view flat. */
const APPROVAL_DIFF_INDENT = 5;
function FileDiffPreview({ diff, filePath, content, dim }: { diff: string; filePath: string; content?: string; dim?: boolean }) {
  const { columns } = useWindowSize();
  const hunks = useMemo<StructuredPatchHunk[]>(() => {
    try { return parsePatch(diff)[0]?.hunks ?? []; } catch { return []; }
  }, [diff]);
  const firstLine = useMemo(() => (content ?? "").split("\n")[0] ?? null, [content]);
  const width = Math.max(20, (columns ?? 80) - 12);
  if (hunks.length === 0) return <Text dimColor>(No content)</Text>;
  return (
    <Box flexDirection="column" marginLeft={APPROVAL_DIFF_INDENT}>
      <Box borderColor="subtle" borderStyle={dashedBorder} flexDirection="column" borderLeft={false} borderRight={false}>
        <StructuredDiffList hunks={hunks} dim={dim ?? false} width={width} filePath={filePath} firstLine={firstLine} fileContent={content} />
      </Box>
    </Box>
  );
}

/** Renders ask / tool_approval interrupts. CC verbatim — one panel at a
 *  time, keyed by toolCallId so React mounts a fresh instance per
 *  interrupt (preventing the previous ask's state from leaking into the
 *  next permission panel). */
export const InterruptRenderer: FC<InterruptRendererProps> = ({ data, onResolve, onActiveChange, onMount }) => {
  useEffect(() => {
    onActiveChange(true);
    onMount?.();
    return () => onActiveChange(false);
  }, [onActiveChange, onMount]);

  if (data.type === "tool_approval") {
    const first = data.approvals[0];
    const filePath = String(first.args?.path ?? first.args?.file_path ?? "");
    const diffText = first.diff ?? "";
    return (
      <Box flexDirection="column">
        {diffText ? (
          <FileDiffPreview diff={diffText} filePath={filePath} content={String((first.args as any)?.content ?? "")} />
        ) : null}
        <PermissionRequest {...makePermissionRequestProps(data, onResolve)} />
      </Box>
    );
  }

  if (data.type === "ask") {
    const qs = data.questions.map((q) => ({ ...q, multiSelect: q.multiSelect ?? false }));
    return (
      <Box flexDirection="column" marginY={spacing.sectionGap}>
        <AskUserQuestionPermissionRequest
          questions={qs}
          onResolve={(answers) => onResolve({ type: "ask", value: { answers } })}
        />
      </Box>
    );
  }

  return null;
};