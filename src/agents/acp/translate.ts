/** ACP → StreamChunk translation. Turns ACP `session/update` notifications
 *  into the backend's existing `StreamChunk` union so the shared `/chat` SSE
 *  pipeline renders ACP turns with the same cards as native lucky turns
 *  (tool_start/tool_end/thinking/token/phase). Stateful across a turn: tool
 *  calls arrive as `tool_call` then progress through `tool_call_update`, so
 *  the translator tracks the pending tool map to emit the matching
 *  `tool_start`/`tool_end` pair and to merge late name info. */

import type { SessionConfigOption, SessionUpdate } from "@agentclientprotocol/sdk";
import type { StreamChunk } from "@/agents/coordinator/types.js";

export interface CliUsage {
  used: number;
  size: number;
  cost?: { currency?: string; amount?: number } | null;
  /** Raw usage_update `_meta` (per-turn token breakdown, provider-specific). */
  meta?: Record<string, unknown>;
}

export interface CliModelInfo {
  model?: string | null;
  availableModels?: string[];
  availableModes?: string[];
  currentMode?: string | null;
  /** Current reasoning-effort selection when the agent advertises a
   *  thought_level config option (AionUi `useAcpConfigOptions` parity). */
  thoughtLevel?: string | null;
}

export class Translator {
  private readonly tools = new Map<string, { name: string }>();
  usage: CliUsage = { used: 0, size: 0 };
  model: CliModelInfo = {};
  /** Full config-options catalog (mode/model/thought_level/…) — the wire
   *  `config_options` array from session/new and config_option_update. */
  configOptions: SessionConfigOption[] = [];
  /** Slash-command catalog surfaced by available_commands_update. */
  availableCommands: unknown[] = [];

  /** Store the config-options catalog and project the model / mode /
   *  thought-level selectors the UI reads (AionUi `useAcpConfigOptions` /
   *  `useAcpModelInfo` parity). */
  applyConfigOptions(options: SessionConfigOption[]): void {
    this.configOptions = options;
    for (const opt of options) {
      if (opt.type !== "select") continue;
      if (opt.id === "model") {
        if (opt.currentValue) this.model.model = opt.currentValue;
        // options are either flat (SessionConfigSelectOption[]) or grouped
        // (SessionConfigSelectGroup[]) — only flat ones carry a `value`.
        const opts = opt.options;
        if (opts && opts.length > 0 && "value" in opts[0]) {
          this.model.availableModels = opts.map((o) => (o as { value: string }).value);
        }
      } else if (opt.id === "mode") {
        if (opt.currentValue) this.model.currentMode = opt.currentValue;
      } else if (opt.id === "thought_level" || opt.id === "reasoning_effort") {
        if (opt.currentValue) this.model.thoughtLevel = opt.currentValue;
      }
    }
  }

  /** Translate one session update into zero or more StreamChunks. */
  translate(update: SessionUpdate): StreamChunk[] {
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        if (update.content.type === "text" && update.content.text) {
          return [{ type: "token", content: update.content.text }];
        }
        return [];
      case "agent_thought_chunk":
        if (update.content.type === "text" && update.content.text) {
          return [{ type: "thinking", content: update.content.text }];
        }
        return [];
      case "user_message_chunk":
        // The frontend already owns the user bubble; echoing it would double it.
        return [];
      case "tool_call":
        return this.translateToolCall(update.toolCallId, update.name ?? update.title, update.status, update.content, update.title ?? undefined, update.kind ?? undefined, update.rawInput, update.rawOutput);
      case "tool_call_update":
        return this.translateToolCall(
          update.toolCallId,
          update.name ?? this.tools.get(update.toolCallId)?.name ?? "tool",
          update.status,
          update.content,
          update.title ?? undefined,
          update.kind ?? undefined,
          update.rawInput,
          update.rawOutput,
        );
      case "plan":
      case "plan_update":
      case "plan_removed":
        return [{ type: "phase", phase: "plan" }];
      case "usage_update":
        this.usage = { used: update.used ?? 0, size: update.size ?? 0, cost: update.cost ?? null, meta: update._meta ?? undefined };
        return [];
      case "current_mode_update":
        this.model.currentMode = update.currentModeId ?? null;
        return [];
      case "config_option_update":
        // Capture the full config-options catalog so the header's model /
        // mode / thought-level selectors reflect the CLI's own runtime state.
        this.applyConfigOptions(update.configOptions ?? []);
        return [];
      case "session_info_update":
        return [];
      case "available_commands_update":
        this.availableCommands = update.availableCommands ?? [];
        return [];
      default:
        return [];
    }
  }

  /** Shared tool_call / tool_call_update path. A completed/failed call emits
   *  the terminal tool_end; a fresh/executing call emits tool_start once. */
  private translateToolCall(
    toolCallId: string,
    name: string,
    status: string | null | undefined,
    content: unknown,
    title?: string,
    kind?: string | null,
    rawInput?: unknown,
    rawOutput?: unknown,
  ): StreamChunk[] {
    const done = status === "completed" || status === "failed";
    const known = this.tools.get(toolCallId);
    this.tools.set(toolCallId, { name });
    const desc = buildParamSummary(
      kind ?? "",
      rawInput && typeof rawInput === "object" ? (rawInput as Record<string, unknown>) : undefined,
    );

    if (done) {
      // rawOutput (the CLI's structured tool result) wins over the content
      // blocks when present — it carries the actual output text/diff/terminal.
      const output = rawOutput !== undefined && rawOutput !== null
        ? (typeof rawOutput === "string" ? rawOutput : safeStringify(rawOutput))
        : extractToolContent(content);
      return [{
        type: "tool_end",
        name,
        toolCallId,
        output,
        // Structured fields for the AionUi MessageAcpToolCall card (diff blocks
        // / images / kind badge). `output` stays the flattened string the generic
        // MessageToolCall card reads as a fallback.
        ...(desc ? { description: desc } : {}),
        ...(kind ? { kind } : {}),
        ...(title ? { title } : {}),
        ...(content !== undefined && content !== null ? { content } : {}),
        ...(rawOutput !== undefined && rawOutput !== null ? { rawOutput } : {}),
        ...(status === "failed" ? { error: output || "tool failed" } : {}),
      }];
    }
    // Emit tool_start only once (the first tool_call sighting), not on every
    // in_progress update — the frontend upserts by id, so re-emitting would
    // just clobber the same card, but it's wasteful.
    if (known && known.name) return [];
    return [{
      type: "tool_start",
      name,
      toolCallId,
      input: rawInput !== undefined && rawInput !== null ? rawInput : (title ? { title } : {}),
      argsText: title,
      ...(desc ? { description: desc } : {}),
      ...(kind ? { kind } : {}),
      ...(title ? { title } : {}),
      ...(content !== undefined && content !== null ? { content } : {}),
    }];
  }
}

/** Stringify a rawOutput payload that isn't already text (e.g. the ACP
 *  AcpRawOutput object) for the tool_end `output` string field. */
function safeStringify(v: unknown): string {
  try { return JSON.stringify(v); } catch { return String(v); }
}

/** Human-readable one-line summary of a tool call's parameters, surfaced as the
 *  tool card's description subtitle. Ported verbatim from AionUi
 *  `buildParamSummary` (common/chat/normalizeToolCall.ts:102-132). Returns
 *  undefined when no recognisable parameter is present. */
function buildParamSummary(kind: string, rawInput?: Record<string, unknown>): string | undefined {
  if (!rawInput) return undefined;
  if (kind === "read" || kind === "edit") {
    return (rawInput.file_path as string) || (rawInput.path as string) || (rawInput.file_name as string);
  }
  if (kind === "execute") {
    return rawInput.command as string;
  }
  if (kind === "search" || kind === "grep") {
    const parts: string[] = [];
    if (rawInput.pattern) parts.push(`"${rawInput.pattern}"`);
    if (rawInput.path) parts.push(`in ${rawInput.path}`);
    else if (rawInput.glob) parts.push(`in ${rawInput.glob}`);
    return parts.length > 0 ? parts.join(" ") : undefined;
  }
  if (kind === "glob") {
    const parts: string[] = [];
    if (rawInput.pattern) parts.push(`${rawInput.pattern}`);
    if (rawInput.path) parts.push(`in ${rawInput.path}`);
    return parts.length > 0 ? parts.join(" ") : undefined;
  }
  if (kind === "write") {
    return (rawInput.file_path as string) || (rawInput.path as string);
  }
  for (const key of ["file_path", "command", "path", "pattern", "query", "url"]) {
    if (rawInput[key] && typeof rawInput[key] === "string") return rawInput[key] as string;
  }
  return undefined;
}

/** Flatten ToolCallContent[] (content blocks + diffs) to a single text blob
 *  for the tool_end output field. Diff blocks become a compact summary — the
 *  frontend's file-changes card parses unified diffs when present. */
function extractToolContent(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const it = item as { type?: string; content?: { type?: string; text?: string }; diff?: unknown };
    if (it.type === "content" && it.content?.type === "text" && it.content.text) parts.push(it.content.text);
    else if (it.type === "diff" && it.diff) parts.push("[diff]");
    else if (it.type === "terminal") parts.push("[terminal]");
  }
  return parts.join("\n");
}
