/** LangChain BaseMessage → SessionMessage normaliser + content/usage extractors.
 *  Pure functions; no I/O. The renderer-facing shape (SessionMessage) is
 *  consumed directly by SessionDetail / agent-panel, so this module is the
 *  single home for the shape contract. */
import type { SessionAttachment, SessionMessage } from './types.js';
import { estimateTokens } from './types.js';
import { isMediaBlock, pickData } from '@/services/session/blobs.js';
import { messageArchiveId } from './ids.js';

/** LangChain message type classifier (the graph module's helper, inlined
 *  with its last consumer): live messages report _getType(); serialised
 *  {lc:1} dicts carry the class name in id[last]. */
function getMsgType(m: any): string | undefined {
  const type = m?._getType?.();
  if (type) return type;
  if (m?.lc === 1 && m?.type === 'constructor' && Array.isArray(m.id)) {
    const cls = m.id[m.id.length - 1];
    if (cls === 'SystemMessage') return 'system';
    if (cls === 'HumanMessage') return 'human';
    if (cls === 'AIMessage' || cls === 'AIMessageChunk') return 'ai';
    if (cls === 'ToolMessage') return 'tool';
  }
  return undefined;
}

/** Pull a tool call's arguments out of either shape LangChain persists: the
 *  parsed `args` object on `AIMessage.tool_calls`, or the raw OpenAI
 *  `function.arguments` JSON string under `additional_kwargs`. */
function extractToolArgs(tc: { args?: unknown; function?: { arguments?: unknown } } | undefined): unknown {
  if (!tc) return undefined;
  if (tc.args !== undefined) return tc.args;
  const fn = tc.function;
  if (typeof fn?.arguments === 'string') {
    try {
      return JSON.parse(fn.arguments);
    } catch {
      return fn.arguments;
    }
  }
  return fn?.arguments;
}

/** Index assistant `tool_calls[i].id → { name, args }` so subsequent
 *  ToolMessages can resolve both their tool name and the args the caller
 *  passed via `tool_call_id` after the checkpoint round-trip. */
function buildToolCallIndex(messages: unknown[]): Map<string, { name: string; args?: unknown }> {
  const idx = new Map<string, { name: string; args?: unknown }>();
  if (!Array.isArray(messages)) return idx;
  for (const raw of messages) {
    const m = raw as {
      tool_calls?: Array<{
        id?: string;
        name?: string;
        args?: unknown;
        function?: { name?: string; arguments?: unknown };
      }>;
      additional_kwargs?: {
        tool_calls?: Array<{
          id?: string;
          name?: string;
          args?: unknown;
          function?: { name?: string; arguments?: unknown };
        }>;
      };
      kwargs?: {
        tool_calls?: Array<{
          id?: string;
          name?: string;
          args?: unknown;
          function?: { name?: string; arguments?: unknown };
        }>;
      };
    };
    // Same classification as the normalizer: {lc:1} dicts carry
    // type:"constructor" with the class in id[last] — live messages
    // report _getType() — and tool_calls nest under kwargs there.
    if (getMsgType(m) !== 'ai') continue;
    const tcs = m.tool_calls ?? m.additional_kwargs?.tool_calls ?? m.kwargs?.tool_calls ?? [];
    for (const tc of tcs) {
      const name = tc?.name ?? tc?.function?.name;
      if (tc?.id && name) idx.set(tc.id, { name, args: extractToolArgs(tc) });
    }
  }
  return idx;
}

/** Message id — the archive's canonical key (`messageArchiveId`), the SAME
 *  derivation `syncCheckpoint` uses for the `messages` table's message_id
 *  column, so a /history row's id always matches what delete/replace/truncate
 *  key off. Explicit message id wins (backend-generated uuid on human/ai rows);
 *  tool rows fall back to `tool:<tool_call_id>`; anything else gets a stable
 *  content-derived `auto:` id. Undefined only for messages the archive never
 *  stores (no id, no createdAt, empty content) — syncCheckpoint skips those. */
function extractMessageId(m: {
  id?: string | string[];
  kwargs?: { id?: string };
  lc_kwargs?: { id?: string } | { name?: string; tool_call_id?: string; content?: unknown };
}): string | undefined {
  const canonical = messageArchiveId(m);
  return typeof canonical === 'string' && canonical.length > 0 ? canonical : undefined;
}

/** Map a single LangChain BaseMessage to the renderer-facing SessionMessage shape. */
export function normalizeMessage(
  raw: unknown,
  fallbackTs: number,
  toolCallIndex: Map<string, { name: string; args?: unknown }>,
  opts?: { extractMedia?: boolean }
): SessionMessage {
  const m = raw as {
    type?: string;
    role?: string;
    content?: unknown;
    name?: string;
    lc_kwargs?: { name?: string; tool_call_id?: string; content?: unknown };
    kwargs?: {
      content?: unknown;
      id?: string;
      name?: string;
      tool_call_id?: string;
      tool_calls?: unknown[];
      additional_kwargs?: { createdAt?: number; tool_calls?: unknown[] };
    };
    tool_call_id?: string;
    tool_calls?: Array<{ id?: string; name?: string; args?: unknown }>;
    id?: string | string[];
    additional_kwargs?: {
      tool_calls?: Array<{ id?: string; name?: string; args?: unknown }>;
      createdAt?: number;
    };
  };
  const role = normaliseRole(getMsgType(m));
  // Content lives at m.content on live BaseMessage but at m.kwargs.content on
  // raw {lc:1,...} dicts from SQLite; fall through both shapes.
  const rawContent = m.content ?? m.kwargs?.content ?? m.lc_kwargs?.content;
  const content = extractContent(rawContent);
  // On the /history inflate path the BlobRefs are already resolved to data
  // URLs — surface image blocks as attachments so the renderer rehydrates the
  // same thumbnails the live send path shows. Off-path (stats/usage) this is
  // skipped: content there still carries raw BlobRef strings and counting
  // them as media would be wrong.
  const attachments = opts?.extractMedia ? extractAttachments(rawContent) : undefined;
  // Recover Anthropic reasoning blocks. Only meaningful on assistant rows —
  // user / tool / system rows don't carry chain-of-thought. Walked on every
  // path (inflate and non-inflate) so the agent-panel's thinking block rehydrates
  // from a checkpoint cache miss too, not only from the archive.
  const reasoning = role === 'assistant' ? extractReasoning(rawContent) : undefined;
  const tcId = m.tool_call_id ?? m.lc_kwargs?.tool_call_id ?? m.kwargs?.tool_call_id;
  const tcEntry = tcId ? toolCallIndex.get(tcId) : undefined;
  const toolName =
    m.name ??
    m.kwargs?.name ??
    m.lc_kwargs?.name ??
    m.tool_calls?.[0]?.name ??
    m.additional_kwargs?.tool_calls?.[0]?.name ??
    (m.kwargs?.additional_kwargs?.tool_calls?.[0] as { name?: string } | undefined)?.name ??
    tcEntry?.name;
  // Args only travel on the assistant's tool_calls; the result row resolves
  // them back via the index so the historic card shows its Input.
  const toolArgs =
    role === 'tool'
      ? (tcEntry?.args ?? extractToolArgs(m.tool_calls?.[0] ?? m.additional_kwargs?.tool_calls?.[0]))
      : undefined;
  const usage = extractUsage(raw);
  // Prefer explicit stamp at message creation; without it, checkpoint reads can
  // re-interpret old messages as just-landed and the usage panel mis-buckets them.
  // Stamp lives at m.additional_kwargs on live BaseMessage, m.kwargs.additional_kwargs on raw {lc:1,...}.
  const ak =
    m.additional_kwargs ??
    (m as { kwargs?: { additional_kwargs?: { createdAt?: number } } }).kwargs?.additional_kwargs ??
    {};
  const explicitTs = ak.createdAt;
  const createdAt =
    typeof explicitTs === 'number' && explicitTs > 0
      ? explicitTs
      : ((raw as { createdAt?: number })?.createdAt ?? fallbackTs);
  // Surface the synthetic kind (compaction_summary / agent_notification) so
  // the renderer doesn't have to grep content. agent_notification rows are
  // background-agent writebacks stored as HumanMessage — flagged here so the
  // panel/pet render them as injected agent replies, not user turns.
  const rawKind = (ak as any).kind;
  const kind =
    rawKind === 'compaction_summary' || rawKind === 'agent_notification'
      ? (rawKind as 'compaction_summary' | 'agent_notification')
      : undefined;
  const before = (ak as any).before;
  const after = (ak as any).after;
  return {
    id: extractMessageId(m),
    role,
    content,
    toolName: role === 'tool' ? toolName : undefined,
    toolArgs: role === 'tool' ? toolArgs : undefined,
    tokenCount: estimateTokens(content),
    createdAt,
    ...(kind ? { kind } : {}),
    ...(typeof before === 'number' ? { before } : {}),
    ...(typeof after === 'number' ? { after } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(usage.usageTokens !== undefined ? { usageTokens: usage.usageTokens } : {}),
    ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
    ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
    ...(usage.cacheRead !== undefined ? { cacheRead: usage.cacheRead } : {}),
    ...(usage.cacheWrite !== undefined ? { cacheWrite: usage.cacheWrite } : {}),
    ...(usage.reasoning !== undefined ? { reasoningTokens: usage.reasoning } : {}),
    ...(usage.modelName ? { modelName: usage.modelName } : {}),
  };
}

export function buildToolCallIndexPublic(messages: unknown[]): Map<string, { name: string; args?: unknown }> {
  return buildToolCallIndex(messages);
}

/** Shape of LangChain's `usage_metadata` on AI responses. Returns `undefined` rather
 *  than 0 when absent so callers can distinguish "no data" from "zero cache". */
interface UsageMeta {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  input_token_details?: { cache_read?: number; cache_creation?: number };
  output_token_details?: Record<string, number>;
}

/** Pull real token usage + cache fields from `usage_metadata` and model name from `response_metadata`. Returns only
 *  fields actually present so callers can fall back to the length-based estimate.
 *  Latest assistant's inputTokens IS the current context size at rest. */
function extractUsage(raw: unknown): {
  usageTokens?: number;
  outputTokens?: number;
  inputTokens?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  modelName?: string;
} {
  // {lc:1, kwargs:{usage_metadata}} dicts nest inside kwargs; live BaseMessage exposes at top.
  const r = raw as {
    usage_metadata?: UsageMeta;
    kwargs?: { usage_metadata?: UsageMeta; response_metadata?: { model_name?: string } };
    response_metadata?: { model_name?: string };
  };
  const um = r.usage_metadata ?? r.kwargs?.usage_metadata;
  const rm = r.response_metadata ?? r.kwargs?.response_metadata;
  if (!um) return {};
  const total = um.total_tokens ?? (um.input_tokens ?? 0) + (um.output_tokens ?? 0);
  const inputTokens =
    um.input_tokens ??
    (typeof um.total_tokens === 'number' && typeof um.output_tokens === 'number'
      ? um.total_tokens - um.output_tokens
      : undefined);
  const modelName = rm?.model_name;
  // Reasoning tokens ride on output_token_details — Anthropic extended-thinking
  // and OpenAI o-series both surface them here (under `reasoning_tokens` /
  // `reasoning` respectively).
  const details = um.output_token_details ?? {};
  const reasoning =
    typeof details.reasoning_tokens === 'number'
      ? details.reasoning_tokens
      : typeof details.reasoning === 'number'
        ? details.reasoning
        : undefined;
  return {
    ...(total > 0 ? { usageTokens: total } : {}),
    ...(um.output_tokens !== undefined ? { outputTokens: um.output_tokens } : {}),
    ...(typeof inputTokens === 'number' ? { inputTokens } : {}),
    ...(um.input_token_details?.cache_read ? { cacheRead: um.input_token_details.cache_read } : {}),
    ...(um.input_token_details?.cache_creation ? { cacheWrite: um.input_token_details.cache_creation } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(modelName ? { modelName } : {}),
  };
}

/** Provider-agnostic token usage — Hermes `agent/usage_pricing.py` canonical
 *  normalizer parity. Reconciles the two provider shapes onto one set of
 *  non-overlapping counters:
 *   - Anthropic: `input_tokens` is the NON-cached input; cache read/creation
 *     are separate additive fields (LangChain maps them to
 *     `input_token_details.cache_read` / `cache_creation`).
 *   - OpenAI: `prompt_tokens` INCLUDES cached tokens; the cache split is only
 *     in `prompt_tokens_details.cached_tokens` (no creation analogue).
 *  Canonical `promptTokens = input + cacheRead + cacheWrite` and
 *  `total = promptTokens + output` (the pricing primitive). `normalizeUsage`
 *  is the single point that maps any `usage_metadata` onto this shape; the
 *  per-message fields above are the display projection of the same data. */
export interface CanonicalUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  model?: string;
}

function num(x: unknown): number {
  return typeof x === 'number' && Number.isFinite(x) ? x : 0;
}

export function normalizeUsage(meta: unknown, model?: string): CanonicalUsage | undefined {
  if (!meta) return undefined;
  const m = meta as UsageMeta;
  if (!m || (m.input_tokens === undefined && m.output_tokens === undefined && m.total_tokens === undefined)) {
    return undefined;
  }
  const input = num(m.input_tokens);
  const output = num(m.output_tokens);
  const cacheRead = num(m.input_token_details?.cache_read);
  const cacheWrite = num(m.input_token_details?.cache_creation);
  const details = m.output_token_details ?? {};
  const reasoning = num(details.reasoning_tokens) || num(details.reasoning);
  return { input, output, cacheRead, cacheWrite, reasoning, ...(model ? { model } : {}) };
}

function normaliseRole(t: string | undefined): SessionMessage['role'] {
  switch (t) {
    case 'human':
    case 'user':
      return 'user';
    case 'ai':
    case 'assistant':
      return 'assistant';
    case 'tool':
      return 'tool';
    default:
      return 'system';
  }
}

/** Sum every assistant message's usage fields. `total` = sum of
 *  `usageTokens` (= provider total_tokens per turn); used by both
 *  stats aggregation and the propagated message written back to the
 *  user session after a delegated run. Returns undefined when no
 *  assistant reported any usage. */
export function aggregateUsage(msgs: SessionMessage[]):
  | {
      input: number;
      output: number;
      total: number;
      cacheRead: number;
      cacheWrite: number;
      reasoning: number;
    }
  | undefined {
  let input = 0,
    output = 0,
    total = 0,
    cacheRead = 0,
    cacheWrite = 0,
    reasoning = 0;
  let seen = false;
  for (const m of msgs) {
    if (m.role !== 'assistant') continue;
    if (typeof m.usageTokens === 'number') {
      total += m.usageTokens;
      seen = true;
    }
    if (typeof m.inputTokens === 'number') {
      input += m.inputTokens;
      seen = true;
    }
    if (typeof m.outputTokens === 'number') {
      output += m.outputTokens;
      seen = true;
    }
    if (typeof m.cacheRead === 'number') {
      cacheRead += m.cacheRead;
      seen = true;
    }
    if (typeof m.cacheWrite === 'number') {
      cacheWrite += m.cacheWrite;
      seen = true;
    }
    if (typeof m.reasoningTokens === 'number') {
      reasoning += m.reasoningTokens;
      seen = true;
    }
  }
  return seen ? { input, output, total, cacheRead, cacheWrite, reasoning } : undefined;
}

/** BaseMessage.content is `string | Array<{ type, text?, ... }>`. */
function extractContent(c: unknown): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => {
        if (typeof part === 'string') return part;
        const p = part as { type?: string; text?: string };
        return p.type === 'text' ? (p.text ?? '') : '';
      })
      .join('');
  }
  return '';
}

/** Pull reasoning text out of a content array. Anthropic ships it as content
 *  blocks with `{type: "thinking", text: ...}` (or `{type: "thinking", thinking: ...}`
 *  depending on the LangChain version); OpenAI-compatible providers (minimax /
 *  o-series / deepseek-r1) stream it through `additional_kwargs.reasoning_content`
 *  — that path is handled in the LLM emission layer (agents/index.ts) and is
 *  not re-derivable from the archived message shape, so this walker only covers
 *  the block-form reasoning. The walker tolerates both spellings so a future
 *  LangChain upgrade doesn't strand archived reasoning. */
function extractReasoning(c: unknown): string {
  if (!Array.isArray(c)) return '';
  let out = '';
  for (const part of c) {
    if (typeof part === 'string') continue;
    const p = part as { type?: string; text?: string; thinking?: string };
    if (p.type !== 'thinking') continue;
    out += typeof p.text === 'string' ? p.text : typeof p.thinking === 'string' ? p.thinking : '';
  }
  return out;
}

/** File extension for a mime type, for synthesising attachment filenames on
 *  messages that lost their original name in storage. */
function mimeExt(mime?: string): string {
  const base = (mime ?? '').split(';')[0].trim().toLowerCase();
  if (base === 'image/png') return '.png';
  if (base === 'image/jpeg' || base === 'image/jpg') return '.jpg';
  if (base === 'image/gif') return '.gif';
  if (base === 'image/webp') return '.webp';
  if (base === 'image/svg+xml') return '.svg';
  return base.startsWith('image/') ? '.bin' : '';
}

/** Pull image/media blocks out of (already-inflated) multimodal content into
 *  the attachment shape the renderer renders. Reuses blobs' block walkers so
 *  every provider shape (OpenAI image_url, Anthropic source, …) is covered. */
function extractAttachments(c: unknown): SessionAttachment[] {
  if (!Array.isArray(c)) return [];
  const out: SessionAttachment[] = [];
  c.forEach((block, i) => {
    if (!isMediaBlock(block)) return;
    const field = pickData(block);
    if (!field) return;
    const dataUrl =
      field.inflateAs === 'dataUrl' ? field.value : `data:${field.mime ?? 'image/png'};base64,${field.value}`;
    out.push({
      id: `att-${i}`,
      name: `image-${i + 1}${mimeExt(field.mime)}`,
      kind: 'image',
      dataUrl,
      size: dataUrl.length,
    });
  });
  return out;
}
