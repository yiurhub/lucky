// Types shared between Main, Preload, and Renderer

// Click interaction is driven by `Live2DConfig.clickActions`, a map of
// Cubism Part id → ClickAction. ClickAction can play an expression
// and/or briefly "blip" Cubism params (set → hold → restore). The
// renderer resolves the clicked drawable's parent Part and walks the
// chain leaf→root for the first configured ancestor. See
// lucky/src/config/schema.ts for the contract.

/** A single click reaction for a Cubism Part. Two shapes:
 *  - { expression }        → fire this expression on every click.
 *  - { expressions: [...] } → cycle through the list; each click advances
 *    one position (mod length). State is held in the renderer (per-part
 *    index) — the same render lifetime, not persisted.
 *  `params`+`value`+`durationMs` briefly set Cubism params then restore
 *  them. All optional; add fields later without breaking configs. */
export interface ClickAction {
  /** Expression (.exp3.json filename, without extension). Mutually exclusive
   *  with `expressions`. Empty/omit = none. */
  expression?: string;
  /** Cycle list. Mutually exclusive with `expression`. */
  expressions?: string[];
  /** Cubism parameter ids to set to `value` for `durationMs`. */
  params?: string[];
  /** Value to set each `params` entry to during the blip. */
  value?: number;
  /** Hold `value` this many ms, then restore each param to its pre-click value. */
  durationMs?: number;
}

/**
 * Cubism runtime config consumed by the lucky-live2d renderer.
 *
 * Three groups by who drives them:
 *   - APPEARANCE:    user picks via UI, renderer just calls m.expression()
 *   - INTERACTION:   pixi-live2d-display runtime drives every frame.
 *                    Renderer must NOT write ParamAngleX/Y/Z,
 *                    ParamBreath, ParamEyeLOpen/ROpen, ParamEyeBallX/Y,
 *                    or any hair/clothing physics param — runtime owns them.
 *                    The fields below are only consulted by the runtime
 *                    (motion groups, when present) or as fallback (click
 *                    reactions when no motion exists).
 *   - TTS:           renderer-driven, runtime doesn't touch it.
 */
/** Map form: categories (emotions/outfits/...) → list of names. The
 *  renderer unions all values into one registry; categories only help the
 *  model choose the right expression in its system prompt. */
export type ExpressionRegistry = string[] | Record<string, string[]>;

export interface Live2DConfig {
  /** All registerable names the renderer must register — emotions, outfits,
   *  accessories, gestures alike. Either flat array (legacy) or map keyed
   *  by category. Single source of truth for what is playable. */
  expressions: ExpressionRegistry;
  idleMotionGroups: string[];
  clickActions: Record<string, ClickAction>;
  idleTriggerMs: number;
  lipSyncParam: string;
}

export interface Persona {
  id: string;
  name: string;
  character: string;
  backstory: string;
  traits: string[];
  voice?: string;
  /**
   * Optional emotion / cue list. The LLM picks from this set inline
   * in replies; the renderer can strip, animate, or hand them off to
   * the TTS provider's emotion parameter. Kept optional because not
   * every persona declares one (the backend's default personality
   * supplies a global fallback).
   */
  emotionVector?: string[];
  /**
   * Path to the Live2D model, relative to ~/.lucky/live2d/.
   * Example: 'lucky/model' → the .model3.json lives under ~/.lucky/live2d/lucky/model/
   * If unset, the loader falls back to DEFAULT_LIVE2D_MODEL.
   */
  live2d_model?: string;
  /**
   * Runtime config for the Live2D model. The renderer reads this instead of
   * hardcoding motion groups / param IDs / thresholds / expressions.
   */
  live2d_config?: Live2DConfig;
  /**
   * Avatar image — a PNG data URL inlined by the main process (from
   * characters/<id>/avatar.png, written from the editor's Live2D head
   * close-up). Absent when the persona has no saved avatar.
   */
  avatar?: string;
}

/** TTS provider identifier — backend-only concept. The renderer
 *  does NOT pick providers; backend config (`defaults.tts.primary`)
 *  selects the active engine. Kept exported so the backend's
 *  TtsPresetSchema can reuse the enum if it wants to. */
export type TtsProviderKind = 'edge' | 'elevenlabs' | 'openai' | 'azure' | 'custom';

/** A single message from the LangGraph checkpoint, normalised by
 *  the backend's `loadFullMessages` (see src/services/session.ts).
 *  Frontend consumes this shape directly for the SessionDetail
 *  modal — keep the field set stable across releases. */
export interface SessionMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  toolName?: string;
  tokenCount: number;
  /** Real token usage from the provider when it returned
   *  `usage_metadata` (assistant messages); absent otherwise. */
  usageTokens?: number;
  /** Prompt-cache read tokens when the provider reports cache activity. */
  cacheRead?: number;
  createdAt: number;
  /** Special message types — only set on synthetic entries the agent inserts
   *  (e.g. `compaction_summary` rides as a HumanMessage but is rendered as a
   *  transcript-row marker, not a user turn; `agent_notification` is a
   *  background-agent writeback rendered as an injected agent reply). */
  kind?: 'compaction_summary' | 'agent_notification';
  /** Media restored from blob storage on the /history read path — images are
   *  real data URLs (the blob was inflated server-side), never BlobRef text. */
  attachments?: { id: string; name: string; kind: 'image' | 'file'; dataUrl: string; size: number }[];
}

/** One cursor-paged window of a session's transcript (upstream `MessageCursorPage`
 *  parity), returned by `sessions:messages`. `oldest_cursor` feeds the next
 *  `before` fetch; `anchor_message_id` fetches a window centred on a message. */
export interface MessageCursorPage {
  items: SessionMessage[];
  oldest_cursor: string | null;
  newest_cursor: string | null;
  has_more_before: boolean;
  has_more_after: boolean;
}

/** dsh's trajectory record kinds — `TrajectoryCellKind` of dsh's ui-trajectory
 *  `trajectory-record.ts`. The session card's distribution chart is drawn from
 *  these rather than from a lucky-side vocabulary. */
export type TrajectoryKind = 'system' | 'user' | 'context' | 'compacted' | 'message' | 'tool' | 'subtool';

/** Aggregated session stats. Returned by `sessions:stats`. */
export interface SessionStats {
  id: string;
  modelId: string;
  contextWindow: number;
  maxTokens: number;
  /** Real tokens from the most recent LLM call in this session —
   *  matches what the provider counted, not an estimate. */
  currentTokens: number;
  /** Fraction of context window used at the most recent call. 0..1. */
  usage: number;
  byRole: { user: number; assistant: number; tool: number; system: number };
  /** Record counts per dsh trajectory kind. */
  byKind: Record<TrajectoryKind, number>;
  /** Sum of input/output tokens across every LLM call in this
   *  session over the past 30 days (read from the usage log). */
  tokensByRole: { input: number; output: number };
  cacheRead: number;
  cacheWrite: number;
}

/** A pluggable install source for Skills / MCP / Providers. `kind` picks
 *  the adapter shape (skills.sh-compatible hub, official-registry-compatible
 *  endpoint, or a provider catalog like models.dev / OpenAI / Anthropic);
 *  `baseUrl` is that adapter's endpoint root. */
export interface RegistrySource {
  id: string;
  kind: 'skill' | 'mcp' | 'provider';
  name: string;
  baseUrl: string;
  /** true = code-defined built-in; false = user-added via the manage modal. */
  builtin: boolean;
  /** Selects which adapter parses search results / install fetches.
   *  Skill: 'skillsh' | 'github' | 'claude-marketplace' | 'clawhub' | 'lobehub' | 'well-known' | 'url'
   *  MCP:   'official' | 'catalog'
   *  Provider: 'presets' | 'modelsdev' | 'openai' | 'anthropic' */
  adapter?: string;
}

/** A RegistrySource plus its current on/off state — what the manage-sources
 *  modal reads and writes back. */
export type ManageableSource = RegistrySource & { enabled: boolean };

/** One row of the backend's adapter catalog — the single source the
 *  manage-sources UI renders its adapter dropdown from, so the frontend
 *  list can't drift from what the adapters actually support. */
export interface AdapterMeta {
  id: string;
  kind: 'skill' | 'mcp' | 'provider';
  label: string;
  sub: string;
  /** Creating a source with this adapter requires a non-empty baseUrl. */
  baseUrlRequired: boolean;
  baseUrlPlaceholder?: string;
  /** Adapter answers keyword search; false = resolve / direct-install only. */
  searchable: boolean;
}

/** Read-path result envelope (the write-path BackendResult counterpart):
 *  success carries the body, failure carries the HTTP status — `status: 0`
 *  means the fetch itself failed (backend unreachable). */
export type BackendEnvelope<T> =
  { ok: true; data: T } | { ok: false; status: number; error?: string; needsAuth?: boolean };

/** Pre-install preview of a registry skill — files fetched through the
 *  source adapter without touching disk. `contents` rides only for text
 *  files ≤64KB; oversized or binary entries carry the path alone. */
export interface SkillPreview {
  kind: 'skill';
  id: string;
  registryId: string;
  source: string;
  files: Array<{ path: string; contents?: string }>;
  frontmatter: Record<string, unknown>;
  body: string;
}

/** Pre-install preview of an MCP server — official-registry entry detail or
 *  a built-in catalog row, plus the resolved install spec when one exists.
 *  `icon` is an absolute http(s) image URL when a source carries one — the
 *  official registry's server schema has no icon field today, so it's
 *  usually absent and the frontend falls back to a letter tile. */
export interface McpPreview {
  kind: 'mcp';
  id: string;
  registryId: string;
  name: string;
  icon?: string;
  title?: string;
  description?: string;
  version?: string;
  readme?: string;
  repositoryUrl?: string;
  remotes?: Array<{ type?: string; url: string }>;
  packages?: Array<{ registryType?: string; identifier?: string; runtimeHint?: string }>;
  installCommand?: string;
  spec?: McpInstallSpec;
  transport?: string;
  auth?: string;
}

/** Deep preview of one provider (+ optional pinned model) from a catalog
 *  source. `siblingModels` is capped at 50 rows. */
export interface ProviderPreview {
  kind: 'provider';
  providerId: string;
  providerName: string;
  baseUrl?: string;
  api?: string;
  docsUrl?: string;
  websiteUrl?: string;
  /** Preset icon-registry name or absolute http(s) URL; the frontend falls
   *  back to a letter tile when it can't resolve the value. */
  icon?: string;
  iconColor?: string;
  model?: {
    id: string;
    name: string;
    contextWindow?: number;
    maxTokens?: number;
    input?: string[];
    output?: string[];
    toolCall?: boolean;
    cost?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  };
  siblingModels: Array<{ id: string; name?: string; contextWindow?: number; maxTokens?: number }>;
}

export type RegistryPreview = SkillPreview | McpPreview | ProviderPreview;

/** MCP connection spec written verbatim on install (mirrors the backend's
 *  McpServerSpec union: stdio carries command/args/env, http carries
 *  url/type/headers — Bearer API keys ride the headers map). */
export type McpInstallSpec =
  | { command: string; args?: string[]; env?: Record<string, string> }
  | { url: string; headers?: Record<string, string>; auth?: 'oauth' };

/** One search hit from a registry. Skill hits carry a hub install id +
 *  install count; MCP hits carry a resolved `spec` for one-tap install via
 *  the existing mcp.add endpoint. */
export interface RegistryHit {
  /** Skill hub id (`owner/repo/slug`) or MCP registry name. */
  id: string;
  /** Stable dedupe key across sources. */
  identifier: string;
  /** Which source produced this hit — install resolves from here. */
  registryId: string;
  name: string;
  description?: string;
  /** Namespace / owner-repo, for the card badge. */
  source: string;
  installs?: number;
  /** Trust tier — drives dedupe priority (builtin > trusted > community). */
  trust: 'builtin' | 'trusted' | 'community';
  /** MCP only: resolved spec, written verbatim on install. */
  spec?: McpInstallSpec;
  /** MCP only: transport label for the card badge. */
  transport?: string;
}

/** A user-saved TTS voice configuration. The renderer stores the
 *  **body template** the backend sends to the provider: dynamic
 *  fields (text / voice / speed / volume / pitch) are `:placeholder`
 *  strings the backend substitutes at request time, static defaults
 *  (audio_setting, pronunciation_dict, subtitle_enable, stream)
 *  are concrete values. Provider selection lives on the backend —
 *  the frontend doesn't choose engines, doesn't carry apiKey. */
export interface TtsPreset {
  id: string;
  name: string;
  /** Selected voice id for this preset, lifted to the top level at
   *  request time so the body template can keep `voice_setting.voice_id`
   *  as the `:voice` placeholder and the substitute step can fill it in.
   *  Optional: presets migrated from the old format read the voice
   *  from `body.voice_setting.voice_id` instead. */
  voice?: string;
  /** JSON body template. Backend substitutes `:text` / `:voice` /
   *  `:speed` / `:volume` / `:pitch` against the active preset +
   *  chat payload at request time. Provider-specific fields (apiKey,
   *  region, model id) belong in backend config, NOT in this body. */
  body: Record<string, unknown>;
}

/** Read `voice_setting.voice_id` out of a body template. Returns
 *  empty string when unset; preserves the `:voice` placeholder so
 *  callers can tell a chosen voice from the unset default. */
export function getVoiceId(body: Record<string, unknown>): string {
  const vs = body.voice_setting;
  if (!vs || typeof vs !== 'object' || Array.isArray(vs)) return '';
  const id = (vs as Record<string, unknown>).voice_id;
  if (typeof id !== 'string' || !id) return '';
  return id;
}

/** Read `voice_setting.speed`. Coerces numeric strings; falls back
 *  to 1.0 when unset or invalid. */
export function getSpeed(body: Record<string, unknown>): number {
  const v = readNumber((body.voice_setting as Record<string, unknown> | undefined)?.speed);
  return v ?? 1.0;
}

/** Read `voice_setting.vol`. Falls back to 0.8. */
export function getVolume(body: Record<string, unknown>): number {
  const v = readNumber((body.voice_setting as Record<string, unknown> | undefined)?.vol);
  return v ?? 0.8;
}

/** Read `voice_setting.pitch`. Falls back to 0. */
export function getPitch(body: Record<string, unknown>): number {
  const v = readNumber((body.voice_setting as Record<string, unknown> | undefined)?.pitch);
  return v ?? 0;
}

/** Return a new body with `voice_setting.vol` replaced. */
export function setVolume(body: Record<string, unknown>, volume: number): Record<string, unknown> {
  const vsRaw = body.voice_setting;
  const vs =
    vsRaw && typeof vsRaw === 'object' && !Array.isArray(vsRaw) ? { ...(vsRaw as Record<string, unknown>) } : {};
  vs.vol = volume;
  return { ...body, voice_setting: vs };
}

/** Return a new body with `voice_setting.speed` replaced. */
export function setSpeed(body: Record<string, unknown>, speed: number): Record<string, unknown> {
  const vsRaw = body.voice_setting;
  const vs =
    vsRaw && typeof vsRaw === 'object' && !Array.isArray(vsRaw) ? { ...(vsRaw as Record<string, unknown>) } : {};
  vs.speed = speed;
  return { ...body, voice_setting: vs };
}

function readNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Canonical body template. The same default ships in the renderer's
 *  `defaultPreset()` and on the backend's TTS route; one place would
 *  be cleaner but the renderer can't import from the backend, so the
 *  two copies are kept in sync manually. The backend's job at request
 *  time is to substitute the `:text` / `:voice` / `:speed` /
 *  `:volume` / `:pitch` placeholders and forward the rest. */
export function defaultTtsBody(): Record<string, unknown> {
  return {
    text: ':text',
    stream: false,
    voice_setting: {
      voice_id: ':voice',
      speed: ':speed',
      vol: ':volume',
      pitch: ':pitch',
    },
    pronunciation_dict: { tone: [] },
    audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
    subtitle_enable: false,
  };
}

export interface Settings {
  sessionId: string;
  apiBaseUrl: string;
  alwaysOnTop: boolean;
  // TTS preferences live ENTIRELY on the renderer side now — the
  // backend's ~/.lucky/config.json no longer carries per-user voice /
  // speed / volume. Active preset is sent with every /chat request.
  ttsEnabled: boolean;
  autoPlayTTS: boolean;
  /** Preset library — user can store many voices and switch instantly. */
  ttsPresets: TtsPreset[];
  /** ID of the currently active preset; read at /chat time. */
  ttsActivePresetId: string;
  /** User-added TTS voices (layered on top of the built-in
   *  VOICES_BY_ENGINE registry in src/shared/voices.ts). Keyed by
   *  engine id; the editor's voice picker unions both lists. */
  ttsVoices?: Record<string, Array<{ id: string; name: string }>>;
  /** Voice input (offline Whisper STT): press the hotkey while the pet
   *  window is focused to dictate a chat message. Optional — absent =
   *  defaults. */
  voiceInput?: {
    enabled: boolean;
    /** Offline model id, e.g. 'sherpa-onnx-whisper-tiny'. See VOICE_MODELS. */
    modelId: string;
    /** Activation hotkey — a single key ("t") or a modifier combo
     *  ("ctrl+shift+v", "meta+k"). Modifiers and the key itself are
     *  all matched case-insensitively; the renderer's capture UI
     *  emits canonical lowercase strings. */
    hotkey: string;
    /** When true, the recognized text is sent through the chat pipeline
     *  the moment recognition ends. When false, the text stays in the
     *  input box for editing before the user sends it manually. */
    autoSend: boolean;
  };
  /** Idle timeout (ms) for the chat input box — auto-closes after this
   *  many ms without a keystroke while the input is open. */
  chatInputIdleMs: number;
  /** Live2D hotkey bindings (VTube Studio parity). Each entry fires a
   *  motion group or expression when the key combo is pressed while
   *  the pet window is focused. `key` uses Electron accelerator
   *  format ('ctrl+1', 'shift+f1', 'a'). `scope: 'window'` (default)
   *  fires only when the pet window has focus; `'global'` registers
   *  a system-wide hotkey via Electron's `globalShortcut`. */
  live2dHotkeys?: {
    enabled: boolean;
    bindings: Array<{
      key: string;
      action: { kind: 'motion'; name: string } | { kind: 'expression'; name: string; mode?: 'replace' | 'stack' };
      scope?: 'window' | 'global';
    }>;
  };
}

export interface ModelInfo {
  id: string;
  name: string;
}

export interface Live2DModelMotion {
  group: string;
  index: number;
  label: string;
}

export interface Live2DModelExpression {
  name: string;
  file: string;
}

export interface Live2DModelResources {
  motions: Live2DModelMotion[];
  expressions: Live2DModelExpression[];
  parts: Array<{ id: string; name?: string }>;
}
