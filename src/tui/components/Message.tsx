/** CC `components/Message.tsx` verbatim port.
 *  Per-message-type dispatcher. CC renders each message type via its own
 *  component (AssistantTextMessage, AssistantToolUseMessage, etc.).
 *  Stripped: React Compiler `_c(n)`/`$[i]`, CC-only deps (bun:bundle, chalk).
 *  Missing CC components → inlined stubs so no new files are created. */
import * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text } from "./design-system/ink.js";

// ── Inlined stubs for CC-only modules (no new files) ──────────────────────

const FIG = { bullet: "●", tick: "✓" } as const;

type Tools = Array<{ name: string }>;
type Command = any;
type AdvisorBlock = any;
type NormalizedUserMessage = any;
type AssistantMessage = any;
type SystemMessage = any;
type GroupedToolUseMessage = any;
type CollapsedReadSearchGroup = any;
type AttachmentMessage = any;
type ProgressMessage = any;
type RenderableMessage = any;
type StreamingToolUse = any;
type StreamingThinking = any;

function isAdvisorBlock(_b: any): boolean { return false; }
function isFullscreenEnvEnabled(): boolean { return false; }
function logError(_e: Error): void {}
function isConnectorTextBlock(_b: any): boolean { return false; }
function hasThinkingContent(_m: any): boolean { return false; }

function buildMessageLookups(_messages: any[], _visible: any[]) {
  return { toolUseByToolUseID: new Map<string, { name: string }>() };
}

function getToolUseID(msg: any): string | null {
  const content = msg?.message?.content ?? [];
  for (const block of content) {
    if (block?.type === "tool_use" && block.id) return block.id;
    if (block?.type === "tool_result" && block.tool_use_id) return block.tool_use_id;
  }
  return null;
}

function getToolUseIDs(messages: any[]): Set<string> {
  const ids = new Set<string>();
  for (const msg of messages) {
    for (const block of msg?.message?.content ?? []) {
      if (block?.type === "tool_use" && block.id) ids.add(block.id);
    }
  }
  return ids;
}

function renderableSearchText(msg: any): string {
  const content = msg?.message?.content ?? [];
  return content
    .map((b: any) => {
      if (b?.type === "text") return b.text ?? "";
      if (b?.type === "thinking") return b.thinking ?? "";
      if (b?.type === "tool_use") return `${b.name ?? ""} ${JSON.stringify(b.input ?? {})}`;
      if (b?.type === "tool_result") return b.text ?? b.content ?? "";
      return "";
    })
    .join(" ");
}

function findToolByName(tools: Tools, name: string): any {
  return tools.find((t) => t.name === name);
}

// ── CC Message.tsx logic (verbatim) ────────────────────────────────────────

type Props = {
  message: NormalizedUserMessage | AssistantMessage | AttachmentMessage | SystemMessage | GroupedToolUseMessage | CollapsedReadSearchGroup;
  lookups: ReturnType<typeof buildMessageLookups>;
  containerWidth?: number;
  addMargin: boolean;
  tools: Tools;
  commands: Command[];
  verbose: boolean;
  inProgressToolUseIDs: Set<string>;
  streamingToolUseIDs?: Set<string>;
  progressMessagesForMessage: ProgressMessage[];
  shouldAnimate: boolean;
  shouldShowDot: boolean;
  style?: "condensed";
  width?: number | string;
  isTranscriptMode: boolean;
  isStatic: boolean;
  onOpenRateLimitOptions?: () => void;
  isActiveCollapsedGroup?: boolean;
  isUserContinuation?: boolean;
  lastThinkingBlockId?: string | null;
  latestBashOutputUUID?: string | null;
};

function MessageImpl({
  message,
  lookups,
  containerWidth,
  addMargin,
  tools,
  commands,
  verbose,
  inProgressToolUseIDs,
  streamingToolUseIDs,
  progressMessagesForMessage,
  shouldAnimate,
  shouldShowDot,
  style,
  width,
  isTranscriptMode,
  isStatic,
  onOpenRateLimitOptions,
  isActiveCollapsedGroup,
  isUserContinuation = false,
  lastThinkingBlockId,
  latestBashOutputUUID,
}: Props): React.ReactNode {
  const msgType = message.type;

  // ── attachment messages ──────────────────────────────────────────────
  if (msgType === "attachment") {
    return null; // Lucky has no AttachmentMessage component
  }

  // ── assistant messages ──────────────────────────────────────────────
  if (msgType === "assistant") {
    const content = Array.isArray(message.message?.content)
      ? message.message.content
      : [];
    const toolCallsInProgress = inProgressToolUseIDs.size;
    const isCompact = style === "condensed";
    return (
      <Box flexDirection="column" width={containerWidth ?? "100%"}>
        {content.map((block: any, idx: number) => (
          <AssistantMessageBlock
            key={block.id ?? `block-${idx}`}
            block={block}
            tools={tools}
            inProgressToolUseIDs={inProgressToolUseIDs}
            verbose={verbose}
            shouldAnimate={shouldAnimate}
            shouldShowDot={shouldShowDot}
            isTranscriptMode={isTranscriptMode}
            lastThinkingBlockId={lastThinkingBlockId}
            advisorModel={message.advisorModel}
            lookups={lookups}
            onOpenRateLimitOptions={onOpenRateLimitOptions}
          />
        ))}
      </Box>
    );
  }

  // ── user messages ───────────────────────────────────────────────────
  if (msgType === "user") {
    const content = Array.isArray(message.message?.content)
      ? message.message.content
      : [];
    return (
      <Box flexDirection="column" marginBottom={addMargin ? 1 : 0}>
        {content.map((block: any, idx: number) => (
          <UserMessageBlock
            key={block.tool_use_id ?? `ublock-${idx}`}
            block={block}
            inProgressToolUseIDs={inProgressToolUseIDs}
            isUserContinuation={isUserContinuation}
            verbose={verbose}
            latestBashOutputUUID={latestBashOutputUUID}
            lookups={lookups}
          />
        ))}
      </Box>
    );
  }

  // ── system messages ─────────────────────────────────────────────────
  if (msgType === "system") {
    const text = message.message?.content?.[0]?.text ?? "";
    if (!text) return null;
    return (
      <Box marginBottom={addMargin ? 1 : 0}>
        <Text dimColor>{text}</Text>
      </Box>
    );
  }

  // ── grouped tool use ────────────────────────────────────────────────
  if (msgType === "grouped_tool_use") {
    const messages = Array.isArray(message.messages) ? message.messages : [];
    return (
      <Box flexDirection="column">
        {messages.map((m: any, i: number) => (
          <MessageImpl
            key={m.uuid ?? `grouped-${i}`}
            message={m}
            lookups={lookups}
            addMargin={addMargin}
            tools={tools}
            commands={commands}
            verbose={verbose}
            inProgressToolUseIDs={inProgressToolUseIDs}
            progressMessagesForMessage={progressMessagesForMessage}
            shouldAnimate={shouldAnimate}
            shouldShowDot={shouldShowDot}
            isTranscriptMode={isTranscriptMode}
            isStatic={isStatic}
            onOpenRateLimitOptions={onOpenRateLimitOptions}
            lastThinkingBlockId={lastThinkingBlockId}
            latestBashOutputUUID={latestBashOutputUUID}
          />
        ))}
      </Box>
    );
  }

  // ── collapsed read/search group ─────────────────────────────────────
  if (msgType === "collapsed_read_search") {
    const count = message.count ?? message.messages?.length ?? 0;
    return (
      <Box marginBottom={addMargin ? 1 : 0}>
        <Text dimColor>{count} read/search operations</Text>
      </Box>
    );
  }

  return null;
}

// ── Per-block renderers (CC logic) ─────────────────────────────────────────

function AssistantMessageBlock({
  block,
  tools,
  inProgressToolUseIDs,
  verbose,
  shouldAnimate,
  shouldShowDot,
  isTranscriptMode,
  lastThinkingBlockId,
  advisorModel,
  lookups,
  onOpenRateLimitOptions,
}: any): React.ReactNode {
  if (!block) return null;
  const bType = block.type;

  // thinking
  if (bType === "thinking" || bType === "redacted_thinking") {
    const id = block.id;
    const isLast = lastThinkingBlockId === id || lastThinkingBlockId === "streaming";
    if (!isLast && isTranscriptMode) return null;
    const text = block.thinking ?? "";
    return (
      <Box marginBottom={1}>
        <Text dimColor italic>{FIG.bullet} Thinking{isLast ? "…" : ""}</Text>
      </Box>
    );
  }

  // text
  if (bType === "text") {
    const text = block.text ?? "";
    if (!text.trim()) return null;
    return (
      <Box marginBottom={1} alignItems="flex-start">
        <Box flexDirection="row">
          <Box minWidth={2}>
            <Text>{FIG.bullet}</Text>
          </Box>
          <Box flexDirection="column">
            <Text>{text}</Text>
          </Box>
        </Box>
      </Box>
    );
  }

  // tool_use
  if (bType === "tool_use") {
    const toolName = block.name ?? "unknown";
    const toolArgs = block.input ?? {};
    const toolId = block.id ?? "";
    const inProgress = inProgressToolUseIDs.has(toolId);
    return (
      <Box marginBottom={1}>
        <Text dimColor>{FIG.bullet} {toolName}</Text>
      </Box>
    );
  }

  // server_tool_use
  if (bType === "server_tool_use") {
    const toolName = block.name ?? "unknown";
    const toolId = block.id ?? "";
    const resolved = lookups?.toolUseByToolUseID?.has(toolId);
    return (
      <Box marginBottom={1}>
        <Text dimColor>{FIG.bullet} {toolName}</Text>
      </Box>
    );
  }

  // advisor
  if (isAdvisorBlock(block)) {
    return null; // Lucky has no AdvisorMessage component
  }

  // server_tool_use result
  if (bType === "server_tool_use_result") {
    return null; // Lucky has no equivalent
  }

  return null;
}

function UserMessageBlock({
  block,
  inProgressToolUseIDs,
  isUserContinuation,
  verbose,
  latestBashOutputUUID,
  lookups,
}: any): React.ReactNode {
  if (!block) return null;
  const bType = block.type;

  // tool_result
  if (bType === "tool_result") {
    const toolUseId = block.tool_use_id ?? "";
    const isError = block.is_error ?? false;
    const content = block.content ?? "";
    return (
      <Box marginBottom={1}>
        <Text dimColor>{FIG.bullet} {isError ? "Error" : "Result"}: {typeof content === "string" ? content.slice(0, 200) : JSON.stringify(content).slice(0, 200)}</Text>
      </Box>
    );
  }

  // text
  if (bType === "text") {
    const text = block.text ?? "";
    if (!text.trim()) return null;
    return (
      <Box marginBottom={1} alignItems="flex-start">
        <Text>{text}</Text>
      </Box>
    );
  }

  return null;
}
