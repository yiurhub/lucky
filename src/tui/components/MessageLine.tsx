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
import { CompactBoundaryMessage } from "./messages/CompactBoundaryMessage.js";

/** Single content block — CC renders each block (text, tool_use, tool_result,
 *  thinking) as its OWN independent item with its own layout. */
const ContentBlock: React.FC<{ part: any; isUser: boolean; streaming: boolean; index: number }> = ({ part, isUser, streaming, index }) => {
  const live = streaming && index === 0;

  if (part.type === "collapsed") {
    return <CollapsedGroup run={part.run} label={part.label} />;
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
      return <UserPromptMessage text={part.text} />;
    }
    return <AssistantTextMessage text={part.text} shouldShowDot={true} />;
  }
  return null;
};

/** CC `applyGrouping` parity — two collapse rules:
 *   1) A run of 2+ consecutive read/grep/glob (any mix) → "N read/search
 *      operations" (CC `collapseReadSearchGroups`).
 *   2) A run of 2+ consecutive same-toolName calls → "N <name> operations"
 *      (CC general grouping — N writes/edits/etc. collapse; ctrl+o expands).
 *  Single calls stay inline. */
const SEARCH_TOOLS = new Set(["read", "grep", "glob"]);
const CollapsedGroup: React.FC<{ run: any[]; label: string }> = ({ run, label }) => {
  const expanded = useExpandShellOutput();
  if (expanded) return <>{run.map((p, i) => <ToolCallCard key={i} part={p} />)}</>;
  return (
    <Box marginBottom={1}>
      <Text dimColor>{label} (ctrl+o to expand)</Text>
    </Box>
  );
};

/** Collapse runs of consecutive tool-calls per the two rules above. */
function groupContent(content: any[]): any[] {
  const out: any[] = [];
  let i = 0;
  while (i < content.length) {
    const p = content[i];
    if (p?.type !== "tool-call") { out.push(p); i++; continue; }
    const name = p.toolName;
    if (SEARCH_TOOLS.has(name)) {
      const run: any[] = [];
      while (i < content.length && content[i]?.type === "tool-call" && SEARCH_TOOLS.has(content[i].toolName)) {
        run.push(content[i]); i++;
      }
      if (run.length >= 2) out.push({ type: "collapsed", run, label: `${run.length} read/search operations` });
      else out.push(...run);
    } else {
      const run: any[] = [];
      while (i < content.length && content[i]?.type === "tool-call" && content[i].toolName === name) {
        run.push(content[i]); i++;
      }
      if (run.length >= 2) out.push({ type: "collapsed", run, label: `${run.length} ${name} operations` });
      else out.push(...run);
    }
  }
  return out;
}

/** A single rendered message — extracted from MessageLine so the parent
 *  (`Messages` below) can render one component per row, mirroring CC's
 *  per-message-row renderItem pattern. */
const MessageRow: React.FC<{ message: ThreadMessageLike; isLast: boolean }> = ({ message, isLast }) => {
  const compaction = (message as any).metadata?.custom?.compaction;
  if (compaction) return <CompactBoundaryMessage />;
  const isUser = message.role === "user";
  const streaming = !isUser && isLast && message.status?.type === "running";
  const blocks = groupContent(message.content);
  return (
    <Box flexDirection="column" width="100%">
      {blocks.map((part: any, i: number) => (
        <ContentBlock key={i} part={part} isUser={isUser} streaming={streaming} index={i} />
      ))}
    </Box>
  );
};

/** Top-level Messages — pulls the whole thread from the runtime context
 *  (REPL owns the canonical list) and renders each row. */
export const MessageLine: React.FC = () => {
  const runtime = useRuntime();
  const list = runtime.messages;
  if (list.length === 0) return null;
  const last = list.length - 1;
  return (
    <Box flexDirection="column" width="100%">
      {list.map((m, i) => (
        <MessageRow key={i} message={m} isLast={i === last} />
      ))}
    </Box>
  );
};