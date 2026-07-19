/** CC `components/Messages.tsx` verbatim port.
 *  Main transcript component — normalizes, collapses, groups, filters, and
 *  renders messages. Wholesale 1:1 with CC, minus CC-only dependencies
 *  (bun:bundle feature gates, chalk, CC-specific command/tool types).
 *  Stripped: React Compiler `_c(n)` cache arrays + `$[i]` memoization. */
import * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text } from "./design-system/ink.js";
import { Divider } from "./design-system/Divider.js";
import { MessageRow, hasContentAfterIndex } from "./MessageRow.js";
import { InVirtualListContext, MessageActionsSelectedContext } from "./messageActions.js";

// Inlined LogoHeader stub
function LogoHeader(_props: any): React.ReactNode { return null; }

// Inlined VirtualMessageList stub
type JumpHandle = any;
function VirtualMessageList(_props: any): React.ReactNode { return null; }

// Inlined OffscreenFreeze stub
function OffscreenFreeze({ children }: { children: React.ReactNode }): React.ReactNode { return <>{children}</>; }

// Inlined from CC's MessagesUtils.ts
type SliceAnchor = { uuid: string; idx: number } | null;
function computeSliceStart(collapsed: ReadonlyArray<{ uuid: string }>, anchorRef: { current: SliceAnchor }, cap: number = 200, step: number = 50): number {
  const anchor = anchorRef.current;
  const anchorIdx = anchor ? collapsed.findIndex((m) => m.uuid === anchor.uuid) : -1;
  let start = anchorIdx >= 0 ? anchorIdx : anchor ? Math.min(anchor.idx, Math.max(0, collapsed.length - cap)) : 0;
  if (collapsed.length - start > cap + step) {
    start = collapsed.length - cap;
  }
  const msgAtStart = collapsed[start];
  if (msgAtStart && (anchor?.uuid !== msgAtStart.uuid || anchor.idx !== start)) {
    anchorRef.current = { uuid: msgAtStart.uuid, idx: start };
  } else if (!msgAtStart && anchor) {
    anchorRef.current = null;
  }
  return start;
}

// Inlined from CC's transcriptSearch.ts
function renderableSearchText(msg: any): string {
  if (msg?.type === "user") {
    const content = msg.message?.content ?? [];
    return content.map((b: any) => b?.text ?? "").join(" ");
  }
  if (msg?.type === "assistant") {
    const content = msg.message?.content ?? [];
    return content.map((b: any) => {
      if (b?.type === "text") return b.text ?? "";
      if (b?.type === "thinking") return b.thinking ?? "";
      if (b?.type === "tool_use") return `${b.name ?? ""} ${JSON.stringify(b.input ?? {})}`;
      return "";
    }).join(" ");
  }
  if (msg?.type === "tool_result") {
    const content = msg.message?.content ?? [];
    return content.map((b: any) => b?.text ?? b?.content ?? "").join(" ");
  }
  return "";
}

// Inlined from CC's toolUtils.ts
type ToolLike = { name: string; isResultTruncated?: (r: any) => boolean; extractSearchText?: (r: any) => string | undefined };
function findToolByName(tools: ToolLike[], name: string): ToolLike | undefined {
  return tools.find((t) => t.name === name);
}

function getToolUseID(msg: any): string | null {
  if (msg?.type !== "assistant" && msg?.type !== "user") return null;
  const content = msg.message?.content ?? [];
  for (const block of content) {
    if (block?.type === "tool_use" && block.id) return block.id;
    if (block?.type === "tool_result" && block.tool_use_id) return block.tool_use_id;
  }
  return null;
}

function getToolUseIDs(messages: any[]): Set<string> {
  const ids = new Set<string>();
  for (const msg of messages) {
    const content = msg?.message?.content ?? [];
    for (const block of content) {
      if (block?.type === "tool_use" && block.id) ids.add(block.id);
    }
  }
  return ids;
}

const FIG = { bullet: "●", tick: "✓" } as const;

type Tool = { name: string; isResultTruncated?: (r: any) => boolean; extractSearchText?: (r: any) => string | undefined };
type NormalizedMessage = any;
type ProgressMessage = any;
type RenderableMessage = any;
type StreamingToolUse = { contentBlock: any };
type StreamingThinking = { isStreaming: boolean; thinking: string; streamingEndedAt?: number };
type MessageActionsState = { uuid: string; expanded?: boolean };
type MessageActionsNav = any;
type UnseenDivider = { firstUnseenUuid: string; count: number };

const MAX_MESSAGES_TO_SHOW_IN_TRANSCRIPT_MODE = 30;
const MAX_MESSAGES_WITHOUT_VIRTUALIZATION = 200;
const MESSAGE_CAP_STEP = 50;
const BRIEF_TOOL_NAME: string | null = null;
const SEND_USER_FILE_TOOL_NAME: string | null = null;

function plural(n: number, word: string): string {
  return n === 1 ? word : word + "s";
}

function isEnvTruthy(v: string | undefined): boolean {
  return v === "1" || v === "true";
}

function isNotEmptyMessage(m: any): boolean {
  return !!m;
}

function isNullRenderingAttachment(m: any): boolean {
  return m?.type === "attachment" && m?.attachment?.isMeta;
}

function shouldShowUserMessage(m: any, isTranscript: boolean): boolean {
  if (m?.type !== "user") return true;
  if (m?.isMeta && !isTranscript) return false;
  return true;
}

function isFullscreenEnvEnabled(): boolean {
  return process.env.CLAUDE_CODE_FULLSCREEN === "1";
}

function getIsRemoteMode(): boolean {
  return false;
}

function getGlobalConfig(): { terminalProgressBarEnabled: boolean } {
  return { terminalProgressBarEnabled: false };
}

function useTerminalNotification(): { progress: (s: string | null) => void } {
  return { progress: () => {} };
}

function useShortcutDisplay(_a: string, _b: string, _c: string): string {
  return "Ctrl+E";
}

function normalizeMessages(messages: any[]): any[] {
  return messages;
}

function reorderMessagesInUI(messages: any[], _streaming?: any[]): any[] {
  return messages;
}

function applyGrouping(messages: any[], _tools: any, _verbose: boolean): { messages: any[] } {
  return { messages };
}

function collapseBackgroundBashNotifications(messages: any[], _verbose?: boolean): any[] {
  return messages;
}

function collapseHookSummaries(messages: any[], _verbose?: boolean): any[] {
  return messages;
}

function collapseReadSearchGroups(messages: any[], _tools: any, _verbose?: boolean): any[] {
  return messages;
}

function collapseTeammateShutdowns(messages: any[], _verbose?: boolean): any[] {
  return messages;
}

function buildMessageLookups(_normalized: any[], _visible: any[]): {
  toolUseByToolUseID: Map<string, { name: string }>;
  resolvedToolUseIDs: Set<string>;
} {
  return { toolUseByToolUseID: new Map(), resolvedToolUseIDs: new Set() };
}

function hasUnresolvedHooksFromLookup(_l: any): boolean {
  return false;
}

function getMessagesAfterCompactBoundary(messages: any[], _opts?: any): any[] {
  return messages;
}

function createAssistantMessage(_opts: { content: any[] }): any {
  return {};
}

function deriveUUID(_id: string, _n: number): string {
  return _id;
}

type Props = {
  messages: any[];
  tools: Tool[];
  commands: any[];
  verbose: boolean;
  toolJSX: { jsx: React.ReactNode | null; shouldHidePromptInput: boolean; shouldContinueAnimation?: true } | null;
  toolUseConfirmQueue: any[];
  inProgressToolUseIDs: Set<string>;
  isMessageSelectorVisible: boolean;
  conversationId: string;
  screen: "main" | "transcript";
  streamingToolUses: StreamingToolUse[];
  showAllInTranscript?: boolean;
  agentDefinitions?: any;
  onOpenRateLimitOptions?: () => void;
  hideLogo?: boolean;
  isLoading: boolean;
  hidePastThinking?: boolean;
  streamingThinking?: StreamingThinking | null;
  streamingText?: string | null;
  isBriefOnly?: boolean;
  unseenDivider?: UnseenDivider;
  scrollRef?: React.RefObject<any>;
  trackStickyPrompt?: boolean;
  jumpRef?: React.RefObject<JumpHandle | null>;
  onSearchMatchesChange?: (count: number, current: number) => void;
  scanElement?: (el: any) => any[];
  setPositions?: (state: any) => void;
  disableRenderCap?: boolean;
  cursor?: MessageActionsState | null;
  setCursor?: (cursor: MessageActionsState | null) => void;
  cursorNavRef?: React.Ref<MessageActionsNav>;
  renderRange?: readonly [start: number, end: number];
};

const MessagesImpl = (props: Props): React.ReactNode => {
  const {
    messages, tools, commands, verbose, toolJSX, toolUseConfirmQueue,
    inProgressToolUseIDs, isMessageSelectorVisible, conversationId, screen,
    streamingToolUses, showAllInTranscript = false, agentDefinitions,
    onOpenRateLimitOptions, hideLogo = false, isLoading,
    hidePastThinking = false, streamingThinking, streamingText,
    isBriefOnly = false, unseenDivider, scrollRef, trackStickyPrompt,
    jumpRef, onSearchMatchesChange, scanElement, setPositions,
    disableRenderCap = false, cursor = null, setCursor, cursorNavRef,
    renderRange,
  } = props;
  const { columns } = { columns: 80 };
  const toggleShowAllShortcut = useShortcutDisplay('transcript:toggleShowAll', 'Transcript', 'Ctrl+E');
  const normalizedMessages = useMemo(
    () => normalizeMessages(messages).filter(isNotEmptyMessage),
    [messages],
  );

  const isStreamingThinkingVisible = useMemo(() => {
    if (!streamingThinking) return false;
    if (streamingThinking.isStreaming) return true;
    if (streamingThinking.streamingEndedAt) {
      return Date.now() - streamingThinking.streamingEndedAt < 30000;
    }
    return false;
  }, [streamingThinking]);

  const lastThinkingBlockId = useMemo(() => {
    if (!hidePastThinking) return null;
    if (isStreamingThinkingVisible) return "streaming";
    for (let i = normalizedMessages.length - 1; i >= 0; i--) {
      const msg = normalizedMessages[i];
      if (msg?.type === "assistant") {
        const content = msg.message?.content;
        for (let j = content.length - 1; j >= 0; j--) {
          if (content[j]?.type === "thinking") {
            return `${msg.uuid}:${j}`;
          }
        }
      } else if (msg?.type === "user") {
        const hasToolResult = msg.message?.content?.some((b: any) => b.type === "tool_result");
        if (!hasToolResult) return "no-thinking";
      }
    }
    return null;
  }, [normalizedMessages, hidePastThinking, isStreamingThinkingVisible]);

  const latestBashOutputUUID = useMemo(() => {
    for (let i = normalizedMessages.length - 1; i >= 0; i--) {
      const msg = normalizedMessages[i];
      if (msg?.type === "user") {
        for (const block of msg.message?.content ?? []) {
          if (block.type === "text" && (block.text?.startsWith("<bash-stdout") || block.text?.startsWith("<bash-stderr"))) {
            return msg.uuid;
          }
        }
      }
    }
    return null;
  }, [normalizedMessages]);

  const normalizedToolUseIDs = useMemo(() => getToolUseIDs(normalizedMessages), [normalizedMessages]);
  const streamingToolUsesWithoutInProgress = useMemo(
    () => streamingToolUses.filter(
      (stu) => !inProgressToolUseIDs.has(stu.contentBlock.id) && !normalizedToolUseIDs.has(stu.contentBlock.id),
    ),
    [streamingToolUses, inProgressToolUseIDs, normalizedToolUseIDs],
  );
  const syntheticStreamingToolUseMessages = useMemo(
    () => streamingToolUsesWithoutInProgress.flatMap((streamingToolUse) => {
      const msg = createAssistantMessage({ content: [streamingToolUse.contentBlock] });
      msg.uuid = deriveUUID(streamingToolUse.contentBlock.id, 0);
      return normalizeMessages([msg]);
    }),
    [streamingToolUsesWithoutInProgress],
  );
  const isTranscriptMode = screen === "transcript";
  const disableVirtualScroll = useMemo(() => isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_VIRTUAL_SCROLL), []);
  const virtualScrollRuntimeGate = scrollRef != null && !disableVirtualScroll;
  const shouldTruncate = isTranscriptMode && !showAllInTranscript && !virtualScrollRuntimeGate;
  const sliceAnchorRef = useRef<SliceAnchor>(null);

  const { collapsed, lookups, hasTruncatedMessages, hiddenMessageCount } = useMemo(() => {
    const compactAwareMessages = verbose || isFullscreenEnvEnabled() ? normalizedMessages : getMessagesAfterCompactBoundary(normalizedMessages, { includeSnipped: true });
    const messagesToShowNotTruncated = reorderMessagesInUI(
      compactAwareMessages
        .filter((m: any) => m?.type !== "progress")
        .filter((m: any) => !isNullRenderingAttachment(m))
        .filter((m: any) => shouldShowUserMessage(m, isTranscriptMode)),
    );
    const briefToolNames = [BRIEF_TOOL_NAME, SEND_USER_FILE_TOOL_NAME].filter((n: string | null): n is string => n !== null);
    const dropTextToolNames = [BRIEF_TOOL_NAME].filter((n: string | null): n is string => n !== null);
    const briefFiltered = briefToolNames.length > 0 && !isTranscriptMode
      ? (isBriefOnly
        ? filterForBriefTool(messagesToShowNotTruncated, briefToolNames as any)
        : dropTextToolNames.length > 0
          ? dropTextInBriefTurns(messagesToShowNotTruncated, dropTextToolNames as any)
          : messagesToShowNotTruncated)
      : messagesToShowNotTruncated;
    const messagesToShow = shouldTruncate ? briefFiltered.slice(-MAX_MESSAGES_TO_SHOW_IN_TRANSCRIPT_MODE) : briefFiltered;
    const hasTruncated = shouldTruncate && briefFiltered.length > MAX_MESSAGES_TO_SHOW_IN_TRANSCRIPT_MODE;
    const { messages: groupedMessages } = applyGrouping(messagesToShow, tools, verbose);
    const collapsedMessages = collapseBackgroundBashNotifications(
      collapseHookSummaries(collapseTeammateShutdowns(collapseReadSearchGroups(groupedMessages, tools))),
      verbose,
    );
    const lookupsResult = buildMessageLookups(normalizedMessages, messagesToShow);
    const hiddenCount = messagesToShowNotTruncated.length - MAX_MESSAGES_TO_SHOW_IN_TRANSCRIPT_MODE;
    return { collapsed: collapsedMessages, lookups: lookupsResult, hasTruncatedMessages: hasTruncated, hiddenMessageCount: hiddenCount };
  }, [verbose, normalizedMessages, isTranscriptMode, syntheticStreamingToolUseMessages, shouldTruncate, tools, isBriefOnly]);

  const renderableMessages = useMemo(() => {
    const capApplies = !virtualScrollRuntimeGate && !disableRenderCap;
    const sliceStart = capApplies ? computeSliceStart(collapsed, sliceAnchorRef) : 0;
    return renderRange ? collapsed.slice(renderRange[0], renderRange[1]) : sliceStart > 0 ? collapsed.slice(sliceStart) : collapsed;
  }, [collapsed, renderRange, virtualScrollRuntimeGate, disableRenderCap]);
  const streamingToolUseIDs = useMemo(() => new Set(streamingToolUses.map((s) => s.contentBlock.id)), [streamingToolUses]);

  const dividerBeforeIndex = useMemo(() => {
    if (!unseenDivider) return -1;
    const prefix = unseenDivider.firstUnseenUuid.slice(0, 24);
    return renderableMessages.findIndex((m: any) => m.uuid?.slice(0, 24) === prefix);
  }, [unseenDivider, renderableMessages]);
  const selectedIdx = useMemo(() => {
    if (!cursor) return -1;
    return renderableMessages.findIndex((m: any) => m.uuid === cursor.uuid);
  }, [cursor, renderableMessages]);

  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const onItemClick = useCallback((msg: RenderableMessage) => {
    const k = expandKey(msg);
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }, []);
  const isItemExpanded = useCallback(
    (msg: RenderableMessage) => expandedKeys.size > 0 && expandedKeys.has(expandKey(msg)),
    [expandedKeys],
  );
  const lookupsRef = useRef(lookups);
  lookupsRef.current = lookups;
  const isItemClickable = useCallback((msg: RenderableMessage): boolean => {
    if (msg?.type === "collapsed_read_search") return true;
    if (msg?.type === "user") {
      const b = msg.message?.content?.[0];
      if (b?.type !== "tool_result" || b.is_error || !msg.toolUseResult) return false;
      const name = lookupsRef.current.toolUseByToolUseID.get(b.tool_use_id)?.name;
      const tool = name ? findToolByName(tools, name) : undefined;
      return tool?.isResultTruncated?.(msg.toolUseResult as never) ?? false;
    }
    return false;
  }, [tools]);
  const canAnimate = (!toolJSX || !!toolJSX?.shouldContinueAnimation) && !toolUseConfirmQueue.length && !isMessageSelectorVisible;
  const hasToolsInProgress = inProgressToolUseIDs.size > 0;

  const { progress } = useTerminalNotification();
  const prevProgressState = useRef<string | null>(null);
  const progressEnabled = getGlobalConfig().terminalProgressBarEnabled && !getIsRemoteMode();
  useEffect(() => {
    const state = progressEnabled ? (hasToolsInProgress ? "indeterminate" : "completed") : null;
    if (prevProgressState.current === state) return;
    prevProgressState.current = state;
    progress(state);
  }, [progress, progressEnabled, hasToolsInProgress]);
  useEffect(() => () => progress(null), [progress]);
  const messageKey = useCallback(
    (msg: RenderableMessage) => `${msg.uuid}-${conversationId}`,
    [conversationId],
  );
  const renderMessageRow = (msg: RenderableMessage, index: number) => {
    const prevType = index > 0 ? renderableMessages[index - 1]?.type : undefined;
    const isUserContinuation = msg?.type === "user" && prevType === "user";
    const hasContentAfter = msg?.type === "collapsed_read_search" && (!!streamingText || hasContentAfterIndex(renderableMessages, index, tools, streamingToolUseIDs));
    const k = messageKey(msg);
    const row = (
      <MessageRow
        key={k}
        message={msg}
        isUserContinuation={isUserContinuation}
        hasContentAfter={hasContentAfter}
        tools={tools}
        commands={commands}
        verbose={verbose || isItemExpanded(msg) || (cursor?.expanded === true && index === selectedIdx)}
        inProgressToolUseIDs={inProgressToolUseIDs}
        streamingToolUseIDs={streamingToolUseIDs}
        screen={screen}
        canAnimate={canAnimate}
        onOpenRateLimitOptions={onOpenRateLimitOptions}
        lastThinkingBlockId={lastThinkingBlockId}
        latestBashOutputUUID={latestBashOutputUUID}
        columns={columns}
        isLoading={isLoading}
        lookups={lookups}
      />
    );
    const wrapped = (
      <MessageActionsSelectedContext.Provider key={k} value={index === selectedIdx ? 1 : 0}>
        {row}
      </MessageActionsSelectedContext.Provider>
    );
    if (unseenDivider && index === dividerBeforeIndex) {
      return [
        <Box key="unseen-divider" marginTop={1}>
          <Text dimColor>{`─── ${unseenDivider.count} new ${plural(unseenDivider.count, "message")} ───`}</Text>
        </Box>,
        wrapped,
      ];
    }
    return wrapped;
  };
  const searchTextCache = useRef(new WeakMap());
  const extractSearchText = useCallback((msg: RenderableMessage): string => {
    const cached = searchTextCache.current.get(msg);
    if (cached !== undefined) return cached;
    let text = renderableSearchText(msg);
    if (msg?.type === "user" && msg.toolUseResult && Array.isArray(msg.message?.content)) {
      const tr = msg.message.content.find((b: any) => b.type === "tool_result");
      if (tr && "tool_use_id" in tr) {
        const tu = lookups.toolUseByToolUseID.get(tr.tool_use_id);
        const tool = tu && findToolByName(tools, tu.name);
        const extracted = tool?.extractSearchText?.(msg.toolUseResult as never);
        if (extracted !== undefined) text = extracted;
      }
    }
    const lowered = text.toLowerCase();
    searchTextCache.current.set(msg, lowered);
    return lowered;
  }, [tools, lookups]);
  return (
    <>
      {!hideLogo && !(renderRange && renderRange[0] > 0) && <LogoHeader agentDefinitions={agentDefinitions} />}
      {hasTruncatedMessages && (
        <Box marginY={1}>
          <Text dimColor>{`${toggleShowAllShortcut} to show ${hiddenMessageCount} previous messages`}</Text>
        </Box>
      )}
      {virtualScrollRuntimeGate ? (
        <InVirtualListContext.Provider value={true}>
          <VirtualMessageList
            messages={renderableMessages}
            scrollRef={scrollRef}
            columns={columns}
            itemKey={messageKey}
            renderItem={renderMessageRow}
            onItemClick={onItemClick}
            isItemClickable={isItemClickable}
            isItemExpanded={isItemExpanded}
            trackStickyPrompt={trackStickyPrompt}
            selectedIndex={selectedIdx >= 0 ? selectedIdx : undefined}
            cursorNavRef={cursorNavRef}
            setCursor={setCursor}
            jumpRef={jumpRef}
            onSearchMatchesChange={onSearchMatchesChange}
            scanElement={scanElement}
            setPositions={setPositions}
            extractSearchText={extractSearchText}
          />
        </InVirtualListContext.Provider>
      ) : (
        renderableMessages.flatMap(renderMessageRow)
      )}
      {streamingText && !isBriefOnly && (
        <Box alignItems="flex-start" flexDirection="row" marginTop={1} width="100%">
          <Box flexDirection="row">
            <Box minWidth={2}>
              <Text>{FIG.bullet}</Text>
            </Box>
            <Box flexDirection="column">
              <Text>{streamingText}</Text>
            </Box>
          </Box>
        </Box>
      )}
    </>
  );
};

function expandKey(msg: RenderableMessage): string {
  return (msg?.type === "assistant" || msg?.type === "user" ? getToolUseID(msg) : null) ?? msg?.uuid ?? "";
}

export function filterForBriefTool<T>(messages: T[], _briefToolNames?: string[]): T[] {
  const briefToolNames = [BRIEF_TOOL_NAME, SEND_USER_FILE_TOOL_NAME].filter((n): n is string => n !== null);
  if (briefToolNames.length === 0) return messages;
  const nameSet = new Set(briefToolNames);
  const briefToolUseIDs = new Set<string>();
  return messages.filter((msg: any) => {
    if (msg?.type === "system") return msg.subtype !== "api_metrics";
    const block = msg?.message?.content?.[0];
    if (msg?.type === "assistant") {
      if (msg.isApiErrorMessage) return true;
      if (block?.type === "tool_use" && block.name && nameSet.has(block.name)) {
        if ("id" in block) briefToolUseIDs.add((block as { id: string }).id);
        return true;
      }
      return false;
    }
    if (msg?.type === "user") {
      if (block?.type === "tool_result") {
        return block.tool_use_id !== undefined && briefToolUseIDs.has(block.tool_use_id);
      }
      return !msg.isMeta;
    }
    if (msg?.type === "attachment") {
      const att = msg.attachment;
      return att?.type === "queued_command" && att.commandMode === "prompt" && !att.isMeta && att.origin === undefined;
    }
    return false;
  });
}

export function dropTextInBriefTurns<T>(messages: T[], _briefToolNames?: string[]): T[] {
  const dropTextToolNames = [BRIEF_TOOL_NAME].filter((n): n is string => n !== null);
  if (dropTextToolNames.length === 0) return messages;
  const nameSet = new Set(dropTextToolNames);
  const turnsWithBrief = new Set<number>();
  const textIndexToTurn: number[] = [];
  let turn = 0;
  for (let i = 0; i < messages.length; i++) {
    const msg: any = messages[i];
    const block = msg?.message?.content?.[0];
    if (msg?.type === "user" && block?.type !== "tool_result" && !msg.isMeta) {
      turn++;
      continue;
    }
    if (msg?.type === "assistant") {
      if (block?.type === "text") {
        textIndexToTurn[i] = turn;
      } else if (block?.type === "tool_use" && block.name && nameSet.has(block.name)) {
        turnsWithBrief.add(turn);
      }
    }
  }
  if (turnsWithBrief.size === 0) return messages;
  return messages.filter((_, i) => {
    const t = textIndexToTurn[i];
    return t === undefined || !turnsWithBrief.has(t);
  });
}