/** CC `components/messages/MessageLine.tsx` + `Messages.tsx` port. Each
 *  content block (text / reasoning / tool-call / compact boundary)
 *  renders as its own independent item with its own layout — CC never
 *  groups blocks; the assistant bubble is the whole `●` gutter row +
 *  markdown column, period. Compaction boundaries (CC `CompactBoundaryMessage`)
 *  are detected off `metadata.custom.compaction` and short-circuit to
 *  the dim ✻ line. */
import * as React from "react";
import { Box, Text } from "./design-system/ink.js";
import { useRuntime, type ThreadMessageLike } from "@/tui/stubs/aui-react-ink.js";
import { ToolCallCard } from "./ToolCallCard.js";
import { ThinkingBlock } from "./ThinkingBlock.js";
import { colors } from "@/tui/design/tokens.js";
import { AssistantTextMessage } from "./messages/AssistantTextMessage.js";
import { UserPromptMessage } from "./messages/UserPromptMessage.js";
import { CompactSummary } from "./messages/CompactSummary.js";
import { CompactBoundaryMessage } from "./messages/CompactBoundaryMessage.js";
import { MessageResponse } from "./MessageResponse.js";
import { CollapsedReadSearchContent } from "./messages/CollapsedReadSearchContent.js";
import { collapseReadSearchGroups } from "@/tui/utils/collapseReadSearch.js";
import { useInterruptData } from "./InterruptProvider.js";

/** Empty pending-approval set shared across renders — avoids allocating one
 *  per MessageRow when no tool approval is in flight. */
const NO_PENDING_APPROVALS = new Set<string>();

/** Single content block — CC renders each block (text, tool_use, tool_result,
 *  thinking) as its OWN independent item with its own layout. */
const ContentBlock: React.FC<{ part: any; isUser: boolean; streaming: boolean; index: number; addMargin: boolean }> = ({ part, isUser, streaming, index, addMargin }) => {
  const live = streaming && index === 0;

  if (part.type === "tool-call") {
    return <ToolCallCard part={part} />;
  }
  if (part.type === "reasoning") {
    return <ThinkingBlock text={part.text} streaming={live} />;
  }
  if (part.type === "text") {
    if (!part.text.trim()) return null;
    if (isUser) {
      return <UserPromptMessage text={part.text} addMargin={addMargin} />;
    }
    return <AssistantTextMessage text={part.text} shouldShowDot={true} addMargin={addMargin} />;
  }
  return null;
};

/** Fast-resume re-attachments after compaction — CC `AttachmentMessage`
 *  rows: each re-attached file renders "⎿ Read <path> (N lines)", plus the
 *  "Plan file referenced (<path>)" line (CC `plan_file_reference`). */
const CompactionResumeRow: React.FC<{ files: Array<{ path: string; lines: number }>; planPath?: string }> = ({ files, planPath }) => (
  <Box marginTop={1} flexDirection="column">
    <MessageResponse>
      <Box flexDirection="column">
        {files.map((f, i) => (
          <Text key={i} dimColor>
            Read <Text bold>{f.path}</Text> ({f.lines} {f.lines === 1 ? "line" : "lines"})
          </Text>
        ))}
        {planPath ? <Text dimColor>Plan file referenced ({planPath})</Text> : null}
      </Box>
    </MessageResponse>
  </Box>
);

/** A single rendered message — extracted from MessageLine so the parent
 *  (`Messages` below) can render one component per row, mirroring CC's
 *  per-message-row renderItem pattern. Memoised: the runtime replaces only the
 *  streaming (last) message with a fresh object per token, so every other row
 *  keeps its reference and skips re-render (CC `OffscreenFreeze`+memo parity). */
const MessageRow = React.memo<{ message: ThreadMessageLike; isLast: boolean; isFirst: boolean }>(({ message, isLast, isFirst }) => {
  // Compaction row: the ✻ boundary + `● Summarized conversation` summary
  // are ALWAYS shown (the "Compacted (ctrl+o to see full summary)" bubble
  // precedes them); ctrl+o additionally unfolds the full summary text
  // (CC transcript-mode branch inside CompactSummary).
  const compaction = (message as any).metadata?.custom?.compaction;
  if (compaction) return (<><CompactBoundaryMessage /><CompactSummary summarized={compaction.summarized} before={compaction.before} summary={compaction.summary} /></>);
  const compactionResume = (message as any).metadata?.custom?.compactionResume;
  if (compactionResume) return <CompactionResumeRow files={compactionResume.files ?? []} planPath={compactionResume.planPath} />;
  const isUser = message.role === "user";
  const streaming = !isUser && isLast && message.status?.type === "running";
  const blocks = Array.isArray(message.content) ? message.content : [];
  return (
    <Box flexDirection="column" width="100%">
      {blocks.map((part: any, i: number) => (
        <ContentBlock key={i} part={part} isUser={isUser} streaming={streaming} index={i} addMargin={!(isFirst && i === 0)} />
      ))}
    </Box>
  );
});

/** Top-level Messages — pulls the whole thread from the runtime context
 *  (REPL owns the canonical list), runs the CC read/search collapse pass
 *  (`collapseReadSearchGroups`, Messages.tsx parity), then renders each row.
 *  Non-candidate messages pass through by reference so per-row memo stays
 *  valid across token streams (CC `OffscreenFreeze`+memo parity). */
export const MessageLine: React.FC = () => {
  const runtime = useRuntime();
  // CC parity: defer the message list so a fast token stream doesn't block
  // the prompt input. React renders the list at a deferred priority (a few
  // tokens stale at most) and keeps input/keystrokes responsive mid-stream.
  const list = React.useDeferredValue(runtime.messages);
  if (list.length === 0) return null;
  // toolCallIds still gated by an in-flight tool_approval interrupt. Their
  // runs must not collapse or the approval dialog would be hidden inside
  // the collapsed group.
  const interruptData = useInterruptData();
  const pendingApprovalIds =
    interruptData?.type === "tool_approval"
      ? new Set(interruptData.approvals.map((a) => a.toolCallId))
      : NO_PENDING_APPROVALS;
  const rows = React.useMemo(
    () => collapseReadSearchGroups(list, pendingApprovalIds),
    [list, pendingApprovalIds],
  );
  const last = rows.length - 1;
  return (
    <Box flexDirection="column" width="100%">
      {rows.map((row, i) => {
        if (row.type === "collapsed_read_search") {
          return <CollapsedReadSearchContent key={row.key} group={row} />;
        }
        if (row.type === "part") {
          const isUser = row.source.role === "user";
          const streaming = !isUser && i === last && row.source.status?.type === "running";
          return (
            <Box key={`part-${i}`} flexDirection="column" width="100%">
              <ContentBlock part={row.part} isUser={isUser} streaming={streaming} index={0} addMargin={i !== 0} />
            </Box>
          );
        }
        return <MessageRow key={i} message={row.msg} isLast={i === last} isFirst={i === 0} />;
      })}
    </Box>
  );
};