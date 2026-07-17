import { useEffect, type FC } from "react";
import { Box } from "ink";
import { spacing } from "../design/tokens.js";
import { AskUserQuestionPermissionRequest } from "./permissions/AskUserQuestionPermissionRequest/AskUserQuestionPermissionRequest.js";
import { PermissionRequest } from "./permissions/PermissionRequest.js";
import { makePermissionRequestProps } from "./permissions/adapter.js";
import { ApprovalDiff } from "./StructuredDiff/ApprovalDiff.js";
import { FileEditToolDiff, FileWriteToolDiff } from "./permissions/diff/index.js";
import type { InterruptRendererProps, InterruptResolve } from "./InterruptProvider.js";

/** Renders ask / tool_approval interrupts. `tool_approval` delegates to the
 *  verbatim CC `PermissionRequest` (Fallback dispatch); `ask` renders the CC
 *  `AskUserQuestionPermissionRequest` for both single- and multi-question
 *  prompts (single-question rides as a one-element `questions` array). */
export const InterruptRenderer: FC<InterruptRendererProps> = ({ data, onResolve, onActiveChange }) => {
  useEffect(() => {
    onActiveChange(true);
    return () => onActiveChange(false);
  }, [onActiveChange]);

  if (data.type === "tool_approval") {
    const first = data.approvals[0];
    const filePath = String(first.args?.path ?? first.args?.file_path ?? "");
    const diffText = first.diff ?? "";
    return (
      <Box flexDirection="column" marginLeft={spacing.messageIndent}>
        {diffText && first.toolName === "write" ? (
          <FileWriteToolDiff diff={diffText} filePath={filePath} content={String((first.args as any)?.content ?? "")} />
        ) : diffText && first.toolName === "update" ? (
          <FileEditToolDiff diff={diffText} filePath={filePath} />
        ) : diffText ? (
          <ApprovalDiff diff={diffText} filePath={filePath} />
        ) : null}
        <PermissionRequest {...makePermissionRequestProps(data, onResolve)} />
      </Box>
    );
  }

  if (data.type === "ask") {
    // CC AskUserQuestion parity: a tabbed, optionally multi-select picker
    // that returns a `question → answer` record. Single-question asks
    // ride as a one-element `questions` array — the picker auto-advances
    // and submits on pick (no separate single-question surface).
    const qs = data.questions.map((q) => ({ ...q, multiSelect: q.multiSelect ?? false }));
    return (
      <Box flexDirection="column" marginLeft={spacing.messageIndent} marginY={spacing.sectionGap}>
        <AskUserQuestionPermissionRequest
          questions={qs}
          onResolve={(answers) => onResolve({ type: "ask", value: { answers } })}
        />
      </Box>
    );
  }

  return null;
};
