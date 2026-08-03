/** ACP → StreamChunk translation. Turns ACP `session/update` notifications
 *  into the backend's existing `StreamChunk` union so the shared `/chat` SSE
 *  pipeline renders ACP turns with the same cards as native lucky turns
 *  (tool_start/tool_end/thinking/token/phase). Stateful across a turn: tool
 *  calls arrive as `tool_call` then progress through `tool_call_update`, so
 *  the translator tracks the pending tool map to emit the matching
 *  `tool_start`/`tool_end` pair and to merge late name info. */

import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { StreamChunk } from "@/agents/coordinator/types.js";

export interface CliUsage {
  used: number;
  size: number;
  cost?: { currency?: string; amount?: number } | null;
}

export interface CliModelInfo {
  model?: string | null;
  availableModels?: string[];
  availableModes?: string[];
  currentMode?: string | null;
}

export class Translator {
  private readonly tools = new Map<string, { name: string }>();
  usage: CliUsage = { used: 0, size: 0 };
  model: CliModelInfo = {};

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
        return this.translateToolCall(update.toolCallId, update.name ?? update.title, update.status, update.content, update.title);
      case "tool_call_update":
        return this.translateToolCall(
          update.toolCallId,
          update.name ?? this.tools.get(update.toolCallId)?.name ?? "tool",
          update.status,
          update.content,
        );
      case "plan":
      case "plan_update":
      case "plan_removed":
        return [{ type: "phase", phase: "plan" }];
      case "usage_update":
        this.usage = { used: update.used ?? 0, size: update.size ?? 0, cost: update.cost ?? null };
        return [];
      case "current_mode_update":
        this.model.currentMode = update.currentModeId ?? null;
        return [];
      case "config_option_update":
        // Capture the model selection surfaced as a config option so the
        // header selector can reflect the CLI's own runtime state.
        for (const opt of update.configOptions ?? []) {
          if (opt.id === "model" && opt.type === "select") {
            this.model.model = opt.currentValue ?? this.model.model;
          }
        }
        return [];
      case "session_info_update":
      case "available_commands_update":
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
  ): StreamChunk[] {
    const done = status === "completed" || status === "failed";
    const known = this.tools.get(toolCallId);
    this.tools.set(toolCallId, { name });

    if (done) {
      const output = extractToolContent(content);
      return [{
        type: "tool_end",
        name,
        toolCallId,
        output,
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
      input: title ? { title } : {},
      argsText: title,
    }];
  }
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
