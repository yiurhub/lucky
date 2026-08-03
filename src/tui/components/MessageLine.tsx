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
import { colors, spacing, glyphs } from "@/tui/design/tokens.js";
import { useExpandShellOutput } from "@/tui/stores/expand-store.js";
import { AssistantTextMessage } from "./messages/AssistantTextMessage.js";
import { UserPromptMessage } from "./messages/UserPromptMessage.js";
import { CompactSummary } from "./messages/CompactSummary.js";
import { CompactBoundaryMessage } from "./messages/CompactBoundaryMessage.js";
import { readSearchRunInfo } from "@/tui/utils/collapseReadSearch.js";
import { useInterruptData } from "./InterruptProvider.js";

/** Empty pending-approval set shared across renders — avoids allocating one
 *  per MessageRow when no tool approval is in flight. */
const NO_PENDING_APPROVALS = new Set<string>();

/** Single content block — CC renders each block (text, tool_use, tool_result,
 *  thinking) as its OWN independent item with its own layout. */
const ContentBlock: React.FC<{ part: any; isUser: boolean; streaming: boolean; index: number; addMargin: boolean }> = ({ part, isUser, streaming, index, addMargin }) => {
  const live = streaming && index === 0;

  if (part.type === "collapsed") {
    return <CollapsedGroup run={part.run} label={part.label} hint={part.hint} active={part.active} />;
  }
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

/** CC `applyGrouping` parity — two collapse rules:
 *   1) A run of 2+ consecutive read/grep/glob (any mix) → CC
 *      `collapseReadSearchGroups` summary: "Read 3 files" / "Searching for
 *      2 patterns…" (present tense while streaming) + ⎿ latest-path hint.
 *   2) A run of 2+ consecutive same-toolName calls → "N <name> operations"
 *      (CC general grouping — N writes/edits/etc. collapse; ctrl+o expands).
 *  Single calls stay inline. */
const SEARCH_TOOLS = new Set(["read", "grep", "glob"]);
const CollapsedGroup: React.FC<{ run: any[]; label: string; hint?: string; active?: boolean }> = ({ run, label, hint, active = false }) => {
  const expanded = useExpandShellOutput();
  if (expanded) return <>{run.map((p, i) => <ToolCallCard key={i} part={p} />)}</>;
  // CC CollapsedReadSearchContent: present tense + full color while active,
  // past tense + dim when done; the expand hint only appears on done rows.
  return (
    <Box marginTop={1} flexDirection="column">
      <Box flexDirection="row">
        <Text dimColor={!active}>{label}</Text>
        {!active && <Text dimColor> (ctrl+o to expand)</Text>}
      </Box>
      {hint ? (
        <Box flexDirection="row">
          <Text dimColor>{glyphs.branch} {hint}</Text>
        </Box>
      ) : null}
    </Box>
  );
};

/** Fast-resume re-attachments after compaction (`__compaction_resume__`
 *  bridge branch) — a dim folded "Read N files" row instead of the raw
 *  `--- path ---\ncontent` dump. */
const CompactionResumeRow: React.FC<{ count: number; paths: string[] }> = ({ count, paths }) => (
  <Box marginTop={1} flexDirection="column">
    <Text dimColor>Read {count} {count === 1 ? "file" : "files"} (re-attached after compaction)</Text>
    {paths[0] ? (
      <Box flexDirection="row">
        <Text dimColor>{glyphs.branch} {paths[0]}</Text>
      </Box>
    ) : null}
  </Box>
);

/** Collapse runs of consecutive tool-calls per the two rules above. A run
 *  stays inline when any member still awaits approval — the approval dialog
 *  renders inside the tool card, so collapsing the run would hide it behind
 *  the summary until ctrl+o (CC keeps pending tool uses visible). */
function groupContent(content: any[], pendingApprovalIds: ReadonlySet<string>): any[] {
  const out: any[] = [];
  let i = 0;
  while (i < content.length) {
    const p = content[i];
    if (p?.type !== "tool-call") { out.push(p); i++; continue; }
    const name = p.toolName;
    const run: any[] = [];
    const isSearch = SEARCH_TOOLS.has(name);
    while (i < content.length && content[i]?.type === "tool-call" && (isSearch ? SEARCH_TOOLS.has(content[i].toolName) : content[i].toolName === name)) {
      run.push(content[i]); i++;
    }
    const runPending = run.some((c) => pendingApprovalIds.has(c.toolCallId));
    if (run.length >= 2 && !runPending) {
      if (isSearch) {
        const info = readSearchRunInfo(run);
        out.push({ type: "collapsed", run, label: info.title, hint: info.hint, active: info.active });
      } else {
        out.push({ type: "collapsed", run, label: `${run.length} ${name} operations` });
      }
    } else out.push(...run);
  }
  return out;
}

/** A single rendered message — extracted from MessageLine so the parent
 *  (`Messages` below) can render one component per row, mirroring CC's
 *  per-message-row renderItem pattern. Memoised: the runtime replaces only the
 *  streaming (last) message with a fresh object per token, so every other row
 *  keeps its reference and skips re-render (CC `OffscreenFreeze`+memo parity). */
const MessageRow = React.memo<{ message: ThreadMessageLike; isLast: boolean; isFirst: boolean }>(({ message, isLast, isFirst }) => {
  const compaction = (message as any).metadata?.custom?.compaction;
  if (compaction) return (<><CompactBoundaryMessage /><CompactSummary before={compaction.before} /></>);
  const compactionResume = (message as any).metadata?.custom?.compactionResume;
  if (compactionResume) return <CompactionResumeRow count={compactionResume.count} paths={compactionResume.paths} />;
  const isUser = message.role === "user";
  const streaming = !isUser && isLast && message.status?.type === "running";
  // toolCallIds still gated by an in-flight tool_approval interrupt. Their
  // runs must not collapse (groupContent checks this) or the approval dialog
  // would be hidden inside the collapsed group.
  const interruptData = useInterruptData();
  const pendingApprovalIds =
    interruptData?.type === "tool_approval"
      ? new Set(interruptData.approvals.map((a) => a.toolCallId))
      : NO_PENDING_APPROVALS;
  const blocks = groupContent(message.content, pendingApprovalIds);
  return (
    <Box flexDirection="column" width="100%">
      {blocks.map((part: any, i: number) => (
        <ContentBlock key={i} part={part} isUser={isUser} streaming={streaming} index={i} addMargin={!(isFirst && i === 0)} />
      ))}
    </Box>
  );
});

/** Top-level Messages — pulls the whole thread from the runtime context
 *  (REPL owns the canonical list) and renders each row. */
export const MessageLine: React.FC = () => {
  const runtime = useRuntime();
  // CC parity: defer the message list so a fast token stream doesn't block
  // the prompt input. React renders the list at a deferred priority (a few
  // tokens stale at most) and keeps input/keystrokes responsive mid-stream.
  const list = React.useDeferredValue(runtime.messages);
  if (list.length === 0) return null;
  const last = list.length - 1;
  return (
    <Box flexDirection="column" width="100%">
      {list.map((m, i) => (
        <MessageRow key={i} message={m} isLast={i === last} isFirst={i === 0} />
      ))}
    </Box>
  );
};