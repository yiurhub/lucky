/** Session shape + types. Pure data; no I/O. */
import { z } from 'zod'
import { countTokens } from './token.js'

/** The engine's context-pressure projection, narrowed to what the console
 *  renders: the numerator and the capacity. Structural on purpose — the
 *  engine reports its own record and lucky never folds it itself. */
export interface ContextPressureProjection {
  projectedTokens?: number
  pressureTokens?: number
  contextWindow?: number
}

/** One session's engine-reported projection view, narrowed to what the
 *  console renders: the blank bit, the token meter's cumulative usage and its
 *  context pressure. The engine integration produces the full record. */
export interface SessionViews {
  blank?: boolean
  tokenUsage?: {
    uncachedInputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    outputTokens: number
  }
  contextPressure?: ContextPressureProjection | null
}

export const SessionConfigSchema = z.object({
  id: z.string(),
  persona: z.string().default('lucky'),
  model: z.string(),
  /** Reasoning effort — dsh's per-model effort id ("auto" follows the model's
   *  provider default). No local vocabulary: the valid ids are whatever the
   *  bound model's dsh reasoning metadata reports. */
  effort: z.string().default('auto'),
  /** Session working directory (Hermes `session_cwd` / CC `cwd` parity). Anchors
   *  every file/shell tool this session runs and surfaces as the system-prompt
   *  `Working directory:` line. Absent → tools fall back to `process.cwd()`. */
  cwd: z.string().optional(),
  /** Conversation display title. User-set title wins over the derived firstPrompt;
   *  absent → the route derives the title from the first user message. */
  title: z.string().optional(),
  /** Pinned to the top of the conversation list. */
  pinned: z.boolean().optional(),
  /** Pinned-section drag order. */
  pinOrder: z.number().optional(),
  /** Assistants-page listing order. */
  sortOrder: z.number().optional(),
  /** Conversation type: 'lucky' (the runtime pipeline, default). Absent = 'lucky'.
   *  Legacy 'aionrs'/'acp' values are normalized to 'lucky' on read. */
  type: z
    .preprocess(v => (v && (v === 'aionrs' || v === 'acp') ? 'lucky' : v), z.literal('lucky').optional())
    .optional(),
  /** CLI spawn spec for conversations. Present only when a CLI agent is active. */
  cli: z
    .object({
      command: z.string(),
      args: z.array(z.string()).optional(),
      env: z.record(z.string(), z.string()).optional(),
      cwd: z.string().optional(),
    })
    .optional(),
  /** Project/group label — the sidebar renders conversations sharing a group
   *  under a project header. */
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
})

export type SessionConfig = z.infer<typeof SessionConfigSchema>

/** Renderer-facing shape for one message in a session's full conversation.
 *  Keep stable — SessionDetail modal consumes this directly. */
export interface SessionAttachment {
  id: string
  name: string
  kind: 'image' | 'file'
  dataUrl: string
  size: number
}

export interface SessionMessage {
  /** Archive message_id (explicit uuid / `tool:<tool_call_id>` / `auto:` hash).
   *  Absent only for rows the archive never stores (id-less system/synthetic). */
  id?: string
  role: 'user' | 'assistant' | 'tool' | 'system'
  content: string
  /** Inflated image/media blocks — only populated on the /history inflate
   *  path, where BlobRefs have been resolved back to data URLs. */
  attachments?: SessionAttachment[]
  toolName?: string
  /** Arguments the caller passed to the tool (the assistant's
   *  `tool_calls[i].args`), resolved via the tool-call index so a historic
   *  tool row rehydrates its Input (path / old_string / new_string …) without
   *  the result row having to carry them. */
  toolArgs?: unknown
  /** Reasoning text recovered from the assistant's content blocks (Anthropic
   *  `{type:"thinking"}` blocks). Surfaces as the agent-panel's ThinkingBlock
   *  on reload, so a historic turn shows its chain-of-thought the same way the
   *  live stream did. Empty when the model didn't emit reasoning or the
   *  provider routed it through `additional_kwargs.reasoning_content` (that
   *  path is not re-derivable from the archived shape — see extractReasoning). */
  reasoning?: string
  /** Synthetic row kinds: compaction_summary renders as a folded card;
   *  agent_notification (a background-agent writeback stored as HumanMessage)
   *  renders as an injected agent reply. Both are flagged so they never show
   *  as a regular user turn. */
  kind?: 'compaction_summary' | 'agent_notification'
  /** Message counts before/after compaction (only on compaction_summary rows). */
  before?: number
  after?: number
  /** Best-effort BPE estimate, display-only. */
  tokenCount: number
  /** Real token count from `usage_metadata.total_tokens` (assistant only). */
  usageTokens?: number
  /** Completion tokens from `usage_metadata.output_tokens`. */
  outputTokens?: number
  /** Input tokens from `usage_metadata.input_tokens`; the latest assistant's value
   *  is the current context size at rest. */
  inputTokens?: number
  /** Prompt-cache reads from `input_token_details.cache_read`. */
  cacheRead?: number
  /** Prompt-cache writes from `input_token_details.cache_creation`. */
  cacheWrite?: number
  /** Internal reasoning tokens from `output_token_details` (OpenAI o-series /
   *  Anthropic extended thinking). Distinct from the `reasoning` TEXT field. */
  reasoningTokens?: number
  /** Unix ms; falls back to checkpoint-read time when BaseMessage has none. */
  createdAt: number
  /** Model identifier from `response_metadata.model_name` (assistant only). */
  modelName?: string
}

/** dsh's trajectory record kinds — `TrajectoryCellKind` of dsh's ui-trajectory
 *  `client/trajectory-record.ts`. The console's message-distribution chart is
 *  drawn from these, not from a lucky-side vocabulary. */
export type TrajectoryKind = 'system' | 'user' | 'context' | 'compacted' | 'message' | 'tool' | 'subtool'

export interface SessionStats {
  id: string
  modelId: string
  /** Stored effort choice — "auto" or a dsh effort id. The renderer's effort
   *  slider reads this to place the thumb. */
  effort: string
  contextWindow: number
  maxTokens: number
  currentTokens: number
  /** Fraction of the context window used at the most recent call. 0..1. */
  usage: number
  /** Record counts per dsh trajectory kind — the distribution the session
   *  card charts. Same classification dsh's trajectory ledger shows. */
  byKind: Record<TrajectoryKind, number>
  tokensByRole: { input: number; output: number }
  cacheRead: number
  cacheWrite: number
  /** Total cost in USD, from the model's cost table (based on dsh's
   *  provider-reported totals). */
  cost?: number
}

/** Wire shape of a cursor-paged transcript window. The services speak
 *  camelCase; the route maps onto these snake_case keys, and the desktop reads
 *  the payload as this type rather than re-declaring it. */
export interface MessagePage<T> {
  items: T[]
  /** Next `before` cursor — the oldest row of the page. */
  oldest_cursor: string | null
  newest_cursor: string | null
  has_more_before: boolean
  has_more_after: boolean
}

/** One row of `GET /api/v1/sessions`: the session config plus the bound
 *  persona, the dsh list projections and the inlined stats. Read verbatim by
 *  the desktop's session panel and pickers, so the route builds it against
 *  this type rather than by hand. */
export interface SessionListItem extends SessionConfig {
  /** Bound persona id, resolved from the personas map. */
  boundPersona: string | null
  active: boolean
  /** dsh's `sessionListMetadata.blank` projection: the log holds no turn, so
   *  the row is a container only. False when it could not be read. */
  blank: boolean
  /** dsh's token-meter projection — the usage ring runs `contextOccupancy`
   *  over it. Null until a provider reports usage with a route capacity. */
  contextPressure: ContextPressureProjection | null
  stats: SessionStats | null
  /** First user message, single line. */
  firstPrompt: string
  /** Log title (user rename or dsh's derivation), falling back to firstPrompt. */
  title: string
}

/** Per-message BPE token estimate; renderer uses it for timeline badges.
 *  Current-context-size uses the provider's `input_tokens` from the latest assistant. */
export function estimateTokens(s: string): number {
  return countTokens(s)
}
