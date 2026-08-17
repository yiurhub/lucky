/** Session shape + types. Pure data; no I/O. */
import { z } from "zod";
import { countTokens } from "@/utils/token/count.js";

export const SessionConfigSchema = z.object({
  id: z.string(),
  persona: z.string().default("lucky"),
  model: z.string(),
  /** Reasoning effort: "low"|"medium"|"high"|"max"|"auto". "auto" follows the
   *  default (max). Defaults to "max" so a fresh session thinks hardest; the
   *  Zod default also retro-fills existing session.json files on parse. */
  effort: z.string().default("max"),
  /** Session working directory (Hermes `session_cwd` / CC `cwd` parity). Anchors
   *  every file/shell tool this session runs and surfaces as the system-prompt
   *  `Working directory:` line. Absent → tools fall back to `process.cwd()`. */
  cwd: z.string().optional(),
  /** Conversation display title (AionUi ChatTitleEditor parity — AionUi
   *  `conversation.name`). User-set title wins over the derived firstPrompt;
   *  absent → the route derives the title from the first user message. */
  title: z.string().optional(),
  /** Pinned to the top of the conversation list (AionUi conversations.pinned). */
  pinned: z.boolean().optional(),
  /** Pinned-section drag order (AionUi extra.sortOrder parity). */
  pinOrder: z.number().optional(),
  /** Assistants-page listing order (AionUi AssistantListItem.sort_order). */
  sortOrder: z.number().optional(),
  /** Conversation type (AionUi TChatConversation.type parity): 'aionrs'
   *  (lucky runtime, default) or 'acp' (ACP/CLI agent). Absent = 'aionrs'. */
  type: z.enum(["acp", "aionrs"]).optional(),
  /** CLI spawn spec for acp conversations (AionUi extra.cli_path/backend/
   *  agent_name parity). Present only on `type:'acp'` sessions. */
  cli: z
    .object({
      command: z.string(),
      args: z.array(z.string()).optional(),
      env: z.record(z.string(), z.string()).optional(),
      cwd: z.string().optional(),
    })
    .optional(),
  /** Project/group label (AionUi conversation project_id parity) — the
   *  sidebar renders conversations sharing a group under a project header. */
  group: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** Set while a turn is running; cleared on clean finalize. If present at
   *  hydrate, the previous turn never finished (killed / crashed / aborted) —
   *  the recovery path injects a [System note] so stale tool calls aren't
   *  re-executed. Hermes restart hot-recovery parity. */
  inFlightTurn: z.object({ startedAt: z.number(), reason: z.string().optional() }).optional(),
  /** Explicitly set on an in-process abort (carries the reason). Same recovery
   *  trigger as a stale `inFlightTurn`. */
  resumePending: z.object({ reason: z.string().optional(), since: z.number() }).optional(),
});

export type SessionConfig = z.infer<typeof SessionConfigSchema>;

/** Renderer-facing shape for one message in a session's full conversation.
 *  Keep stable — SessionDetail modal consumes this directly. */
export interface SessionAttachment {
  id: string;
  name: string;
  kind: "image" | "file";
  dataUrl: string;
  size: number;
}

export interface SessionMessage {
  /** Archive message_id (explicit uuid / `tool:<tool_call_id>` / `auto:` hash).
   *  Absent only for rows the archive never stores (id-less system/synthetic). */
  id?: string;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  /** Inflated image/media blocks — only populated on the /history inflate
   *  path, where BlobRefs have been resolved back to data URLs. */
  attachments?: SessionAttachment[];
  toolName?: string;
  /** Arguments the caller passed to the tool (the assistant's
   *  `tool_calls[i].args`), resolved via the tool-call index so a historic
   *  tool row rehydrates its Input (path / old_string / new_string …) without
   *  the result row having to carry them. */
  toolArgs?: unknown;
  /** Reasoning text recovered from the assistant's content blocks (Anthropic
   *  `{type:"thinking"}` blocks). Surfaces as the agent-panel's ThinkingBlock
   *  on reload, so a historic turn shows its chain-of-thought the same way the
   *  live stream did. Empty when the model didn't emit reasoning or the
   *  provider routed it through `additional_kwargs.reasoning_content` (that
   *  path is not re-derivable from the archived shape — see extractReasoning). */
  reasoning?: string;
  /** Synthetic row kinds: compaction_summary renders as a folded card;
   *  agent_notification (a background-agent writeback stored as HumanMessage)
   *  renders as an injected agent reply. Both are flagged so they never show
   *  as a regular user turn. */
  kind?: "compaction_summary" | "agent_notification";
  /** Message counts before/after compaction (only on compaction_summary rows). */
  before?: number;
  after?: number;
  /** Best-effort BPE estimate, display-only. */
  tokenCount: number;
  /** Real token count from `usage_metadata.total_tokens` (assistant only). */
  usageTokens?: number;
  /** Completion tokens from `usage_metadata.output_tokens`. */
  outputTokens?: number;
  /** Input tokens from `usage_metadata.input_tokens`; the latest assistant's value
   *  is the current context size at rest. */
  inputTokens?: number;
  /** Prompt-cache reads from `input_token_details.cache_read`. */
  cacheRead?: number;
  /** Prompt-cache writes from `input_token_details.cache_creation`. */
  cacheWrite?: number;
  /** Internal reasoning tokens from `output_token_details` (OpenAI o-series /
   *  Anthropic extended thinking). Distinct from the `reasoning` TEXT field. */
  reasoningTokens?: number;
  /** Unix ms; falls back to checkpoint-read time when BaseMessage has none. */
  createdAt: number;
  /** Model identifier from `response_metadata.model_name` (assistant only). */
  modelName?: string;
}

export interface SessionStats {
  id: string;
  modelId: string;
  /** Stored effort choice ("auto" or a level); default "max". The renderer's
   *  effort bar reads this to mark the active pill. */
  effort: string;
  contextWindow: number;
  maxTokens: number;
  currentTokens: number;
  /** Fraction of the context window used at the most recent call. 0..1. */
  usage: number;
  byRole: { user: number; assistant: number; tool: number; system: number };
  tokensByRole: { input: number; output: number };
  cacheRead: number;
  cacheWrite: number;
  /** Internal reasoning tokens summed across the session (historical only). */
  reasoningTokens: number;
  /** Total cost in USD (historical only, based on model's cost table). */
  cost?: number;
}

/** Per-message BPE token estimate; renderer uses it for timeline badges.
 *  Current-context-size uses the provider's `input_tokens` from the latest assistant. */
export function estimateTokens(s: string): number {
  return countTokens(s);
}