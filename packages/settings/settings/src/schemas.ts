import { z } from 'zod'

// ── Model definition (single schema, discriminated by `input` array contents) ──
// Generator kinds — the union covers every multimodal modality used by
// current providers AND future ones (image / video / audio generation
// routes already exist in the runtime; this is the schema side
// catching up). `embedding` covers text-vec providers; `image` /
// `audio` / `video` cover both the input and output side of any
// vision / speech / video model — a vision-capable LLM lists input:
// ["text", "image"], an image generator lists input: ["text"] output:
// ["image"] (output is informational; input is enforced).
//
//   LLM entries:           input: ["text"]                      (chat completion)
//   Vision LLM entries:    input: ["text", "image"]             (multimodal chat)
//   TTS entries:           input: ["tts"]                       (TTS — handled via the tts route)
//   Embedding entries:     input: ["text"]                      (text vector)
//   Image gen entries:     input: ["text"], output: ["image"]   (generation)
//   Video gen entries:     input: ["text"], output: ["video"]   (generation)
//   Audio gen entries:     input: ["text"], output: ["audio"]   (generation; non-TTS)
/** pi-ai thinking levels, in escalation order (dsh-llm-pi-ai's vocabulary). */
export const REASONING_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

const ReasoningEffortsSchema = z.union([
  z.literal(false),
  z.record(z.enum(REASONING_EFFORT_LEVELS), z.union([z.string(), z.null()])),
])

const ModelSchema = z.object({
  /** Config identifier, e.g. "MiniMax-M2.7" or "speech-2.5-hd-preview" or "sdxl-1.0" */
  id: z.string(),
  /** Display name */
  name: z.string(),
  /** Input kinds this model accepts. Multimodal in; output is
   *  expressed via the parallel `output` field. */
  input: z.array(z.enum(['text', 'tts', 'image', 'audio', 'video', 'embedding'])),
  /** Output kinds this model produces. Informational — the runtime
   *  uses it to assert that the agent's expected output modality
   *  matches the chosen model (e.g. a TTS request will fail-fast if
   *  the picked model has output: ["text"] only). */
  output: z.array(z.enum(['text', 'tts', 'image', 'audio', 'video', 'embedding'])).optional(),
  /** Per-token / per-image / per-second cost in USD. Interpretation
   *  depends on the generator kind — LLM uses token cost, image
   *  uses per-image cost (storing as `input` cost with metadata), audio
   *  uses per-minute, etc. Schema stays uniform; units are documented
   *  per kind. */
  cost: z
    .object({
      input: z.number(),
      output: z.number(),
      cacheRead: z.number(),
      cacheWrite: z.number(),
    })
    .optional(),
  /** Max context window in tokens (LLM only) */
  contextWindow: z.number().optional(),
  /** Max output tokens (LLM only) */
  maxTokens: z.number().optional(),
  /** Declares the model honours an effort / reasoning-control param (OpenAI
   *  `reasoning_effort` / Anthropic `thinking`). Support defaults to true —
   *  CC defaults to support for unknown models, and effort must flow for the
   *  default-max behaviour to work out of the box. Set false on a model that
   *  rejects the param: it stores/displays effort but never 400s a turn.
   *  Optional (not `.default(true)`): consumers treat absent as supported
   *  (`!== false`). */
  effort: z.boolean().optional(),
  /** Offered thinking levels and the wire spelling each sends (pi-ai's
   *  `reasoningEfforts`); `false` pins a non-reasoning model. Absent inherits
   *  the engine catalog's capability for a catalog model, or no reasoning for a
   *  hand-declared one. */
  reasoningEfforts: ReasoningEffortsSchema.optional(),
  /** Generation endpoint URL (TTS / image-gen / video-gen — anything
   *  where the model's main contract is an HTTP POST). */
  url: z.string().optional(),
  /** Stable hash of the model config row, written by the renderer
   *  after the add modal to identify a model across renames. Not
   *  enforced by Zod today; carried for forward-compat. */
  // (placeholder — see [[lucky-providers-model-row]])
})

// ── LLM provider ──
/** cc-switch `ProviderCategory` union, verbatim (src/types.ts) — the shared
 *  vocabulary for vendor classification across both frontends. */
export const PROVIDER_CATEGORIES = [
  'official',
  'cn_official',
  'cloud_provider',
  'aggregator',
  'third_party',
  'custom',
  'omo',
  'omo-slim',
] as const

/** cc-switch `ClaudeApiKeyField` union, verbatim — names the conceptual auth
 *  slot a provider's key belongs in (Anthropic-style endpoints distinguish
 *  the two headers). */
export const PROVIDER_API_KEY_FIELDS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'] as const

/** Coding-plan ids cc-switch routes on (its `codingPlanProvider` union). Only
 *  `zhipu_team` actually changes routing — the team plan's base URL is the same
 *  as the personal one, so it cannot be detected; every other value is a label
 *  over what the base URL already resolves to. */
export const CODING_PLAN_PROVIDERS = [
  'kimi',
  'zhipu',
  'zhipu_team',
  'minimax',
  'zenmux',
  'volcengine',
  'opencode_go',
] as const

/** cc-switch `TEMPLATE_TYPES` verbatim. `custom` and the script templates run
 *  the user's own JS; the native ones (github_copilot / token_plan / balance /
 *  official_subscription) are answered by dedicated host queries instead. */
export const TEMPLATE_TYPES = {
  CUSTOM: 'custom',
  GENERAL: 'general',
  NEW_API: 'newapi',
  GITHUB_COPILOT: 'github_copilot',
  TOKEN_PLAN: 'token_plan',
  BALANCE: 'balance',
  OFFICIAL_SUBSCRIPTION: 'official_subscription',
} as const

/** cc-switch `NATIVE_USAGE_TEMPLATES` — templates whose query the host answers
 *  itself, so the extractor editor and the script help are hidden for them. */
export const NATIVE_USAGE_TEMPLATES: readonly string[] = [
  TEMPLATE_TYPES.GITHUB_COPILOT,
  TEMPLATE_TYPES.TOKEN_PLAN,
  TEMPLATE_TYPES.BALANCE,
  TEMPLATE_TYPES.OFFICIAL_SUBSCRIPTION,
]

/** Per-provider usage query (cc-switch `meta.usage_script`). Field-for-field
 *  its `UsageScript` interface: the script builds a request the host sends and
 *  an `extractor` the host calls with the response — the code itself never does
 *  I/O. `apiKey`/`baseUrl`/`accessToken`/`userId` override the provider's own
 *  for templates that need different credentials. */
export const UsageScriptSchema = z
  .object({
    enabled: z.boolean(),
    language: z.literal('javascript').optional(),
    code: z.string().optional(),
    timeout: z.number().int().positive().optional(),
    templateType: z.enum(Object.values(TEMPLATE_TYPES) as [string, ...string[]]).optional(),
    apiKey: z.string().optional(),
    baseUrl: z.string().optional(),
    accessToken: z.string().optional(),
    userId: z.string().optional(),
    accessKeyId: z.string().optional(),
    secretAccessKey: z.string().optional(),
    teamOrganizationId: z.string().optional(),
    teamProjectId: z.string().optional(),
    codingPlanProvider: z.enum(CODING_PLAN_PROVIDERS).optional(),
    autoQueryInterval: z.number().int().nonnegative().optional(),
  })
  .passthrough()

export type UsageScript = z.infer<typeof UsageScriptSchema>

/** cc-switch `createUsageScript` defaults. */
export const USAGE_SCRIPT_DEFAULTS = {
  enabled: false,
  language: 'javascript',
  code: '',
  timeout: 10,
  autoQueryInterval: 5,
} as const

/** cc-switch provider meta. Only the usage query is modeled; anything else
 *  under `meta` round-trips untouched. */
export const ProviderMetaSchema = z.object({ usage_script: UsageScriptSchema.optional() }).passthrough()

export type ProviderMeta = z.infer<typeof ProviderMetaSchema>

const ProviderSchema = z
  .object({
    /** API base URL */
    baseUrl: z.string(),
    /** API key */
    apiKey: z.string(),
    /** API protocol — cc-switch `ClaudeApiFormat` vocabulary (anthropic /
     *  openai_chat / openai_responses / gemini_native). Free-form on purpose:
     *  legacy spellings on disk alias to these at the merged-view choke point. */
    api: z.string(),
    /** Display name for the UI — defaults to the provider id when absent */
    displayName: z.string().optional(),
    /** Icon — a registry name, or a custom image source (data URL / http(s) URL) */
    icon: z.string().max(350_000).optional(),
    /** Icon tint (hex) for monochrome inline-SVG icons */
    iconColor: z.string().optional(),
    /** Provider category (cc-switch union) */
    category: z.enum(PROVIDER_CATEGORIES).optional(),
    /** Auth env-field selector (cc-switch ClaudeApiKeyField); meaningful for
     *  anthropic-messages providers — which header the key authenticates. */
    apiKeyField: z.enum(PROVIDER_API_KEY_FIELDS).optional(),
    /** Vendor type marker (cc-switch providerType parity, free-form incl.
     *  oauth markers like "github_copilot"). */
    providerType: z.string().optional(),
    /** Provider homepage for the card link */
    websiteUrl: z.string().optional(),
    /** Available models under this provider */
    models: z.array(ModelSchema),
    /** cc-switch provider meta — carries the coding-plan usage query. */
    meta: ProviderMetaSchema.optional(),
  })
  // cc-switch parity: fields we don't model yet (notes, sortIndex, …)
  // round-trip through the store instead of being stripped on write.
  .passthrough()

// ── Live2D model config (consumed by the lucky-live2d desktop pet) ──
//
// Three groups, by WHO drives them:
//
//   1. APPEARANCE — user-controlled via UI
//        expressions: user picks from the right-click menu; runtime
//        applies via m.expression(name). The renderer does NOT
//        auto-cycle these.
//
//   2. INTERACTION — driven by the pixi-live2d-display runtime
//        Mouse tracking, eye blink, breath, hair/clothing physics,
//        natural head sway are ALL handled by
//        pixi-live2d-display's internalModel.update() every frame.
//        The renderer MUST NOT drive ParamAngleX/Y/Z, ParamBreath,
//        ParamEyeBallX/Y, ParamEyeLOpen/ROpen, etc. — those are
//        runtime territory. The fields below only matter when the
//        model has motion files (idleMotionGroups, tapMotionGroups)
//        OR for fallback reactions when motion is missing.
//
//   3. TTS — driven by the renderer (no runtime equivalent)
//        lipSyncParam: TTS audio drives mouth open/close.
//
// The schema deliberately does NOT expose ParamAngleX/Y/Z,
// ParamEyeLOpen/ROpen, ParamBreath, ParamEyeBallX/Y, etc. The
// renderer must never write those — runtime owns them.

// ── Click interaction ──
//
// On click the renderer resolves WHICH Cubism Part ("部位") of the model is
// under the cursor — it picks the topmost drawable hit, then maps it to its
// parent Part id. That Part id is the key in this map; the value is a
// ClickAction OBJECT describing the reaction:
//
//     clickActions: {
//       "<partId>": {
//         "expressions": ["<expressionName>"],   // play .exp3.json (optional)
//         "params":      ["<paramId>"],          // Cubism params to blip
//         "value":       0.9,                    // value to set during the blip
//         "durationMs":  280                     // hold then restore (ms)
//       }
//     }
//
// `expressions` cycles on each click; `params`+`value`+`durationMs` briefly set
// Cubism params and restore them. Both are optional and stack. When a click
// hits a Part NOT in this map (or an entry with nothing set), the renderer
// falls back to a random expression. Users discover Part ids by clicking
// (the renderer logs them).

/** A single click reaction for a Cubism Part. Object form (not a bare string)
 *  so a click can do more than play an expression — it can also "blip" Cubism
 *  params (set → hold → restore). Add more fields later without a migration. */
const ClickActionSchema = z.object({
  /** Expression names (.exp3.json filename, without extension) to play on
   *  click. Each click advances one step (mod length); a single-element
   *  list behaves as a single-shot. The renderer keeps the per-part
   *  index in memory (resets on app restart, not persisted). Every name
   *  must appear in the persona's `expressions` registry. */
  expressions: z.array(z.string()).optional(),
  /** Cubism parameter ids to briefly set to `value` for `durationMs` (a blip).
   *  Prefer renderer-safe params; runtime-owned params are written every
   *  frame by the runtime and a manual blip will be overwritten. */
  params: z.array(z.string()).optional(),
  /** Value to set each `params` entry to during the blip. */
  value: z.number().optional(),
  /** How long (ms) to hold `value` before restoring each param to its pre-click
   *  value. 0 / omit = set permanently (rarely useful). */
  durationMs: z.number().int().nonnegative().optional(),
})

const Live2DConfigSchema = z.object({
  // ── APPEARANCE ─────────────────────────────────
  /** Registerable names — emotions, outfits, accessories, gestures alike.
   *  Accepts either a flat array (legacy) or a map keyed by category name
   *  (recommended). The renderer unions all values regardless of key, so
   *  every name playable by click actions or the LLM tool must appear
   *  somewhere. */
  expressions: z.union([z.array(z.string()), z.record(z.string(), z.array(z.string()))]).default({}),

  // ── INTERACTION (runtime-driven) ───────────────
  /** Motion group names the runtime tries for idle motions.
   *  Each tick the renderer calls m.motion(group); missing groups
   *  are silently skipped (model has no .motion3.json for them). */
  idleMotionGroups: z.array(z.string()).default(() => []),

  /** Click → part-id → ClickAction map. Key is the Cubism Part id the
   *  renderer resolves under the cursor (parent Part of the topmost
   *  drawable hit). Unmatched clicks fall back to a random expression. */
  clickActions: z.record(z.string(), ClickActionSchema).default({}),

  /** Idle motion timing (ms). Only effective when idleMotionGroups is non-empty. */
  idleTriggerMs: z.number().int().positive().default(12_000),

  // ── TTS (renderer-driven) ──────────────────────
  /** Cubism parameter ID driven by TTS audio RMS (mouth open).
   *  This is the ONE param the renderer writes — runtime doesn't
   *  touch it. */
  lipSyncParam: z.string().default('ParamMouthOpenY'),
})

/** The click-reaction and Cubism-runtime contracts — the persona schema's own
 *  types, which the desktop's Live2D stage reads (it drives the model from the
 *  bound persona's config). */
export type ExpressionRegistry = z.infer<typeof Live2DConfigSchema>['expressions']
export type ClickAction = z.infer<typeof ClickActionSchema>
export type Live2DConfig = z.infer<typeof Live2DConfigSchema>

// ── Persona / character ──
export const PersonaSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** System prompt / character definition */
  character: z.string().optional(),
  traits: z.array(z.string()).optional(),
  /** Longer character background. No lucky-side writer sets it today — a
   *  hand-written persona file may carry one, and the memory graph reads it
   *  defensively — so it stays optional rather than being dropped. */
  backstory: z.string().optional(),
  /** The `## Voice` style block — prose describing how the character talks,
   *  which the prompt carries for the model to read. NOT a voice id. */
  voice: z.string().optional(),
  /** TTS engine this character speaks through — an engine id (`edge`, or
   *  `"<providerId>/<modelId>"`), the same id `defaults.tts.primary` stores.
   *  Absent → the global engine. */
  ttsEngine: z.string().optional(),
  /** The engine voice this character is spoken with, by id (`zh-CN-XiaoxiaoNeural`).
   *  Distinct from `voice` above, which is the `## Voice` style block the model
   *  reads — an engine id written there would have the character describe
   *  itself as a speech synthesizer. Absent → the engine's own voice. */
  ttsVoice: z.string().optional(),
  /**
   * Voice / emotion tags the character can produce inline in their text
   * (e.g. "(laughs)", "(sighs)"). Surfaced in the system prompt so the
   * LLM knows the vocabulary; the renderer / TTS layer can choose how
   * to interpret them (strip, animate, or pass through to the TTS
   * provider's emotion parameter).
   */
  emotionVector: z.array(z.string()).optional(),
  /**
   * Path to the Live2D model, relative to ~/.lucky/live2d/.
   * Example: 'lucky/model' → the .model3.json lives under
   *          ~/.lucky/live2d/lucky/model/
   * Consumed by the lucky-live2d desktop pet.
   */
  live2d_model: z.string().optional(),
  /**
   * Live2D runtime config (idle / click / expressions / parameters).
   * Consumed by the lucky-live2d desktop pet — must NOT be hardcoded
   * in the renderer; the renderer reads it from the loaded persona.
   */
  live2d_config: Live2DConfigSchema.optional(),
  /**
   * Avatar image file name (relative to the persona's characters/<id>/
   * dir, e.g. "avatar.png"). The file itself is written by
   * PUT /api/v1/personas/:id/avatar; the lucky-live2d main process
   * inlines it as a data URL for the renderer.
   */
  avatar: z.string().optional(),
})

// ── Memory section (core owns only the slots it uses itself) ──
//
//   `embedder` / `vectorStore` / `llm` are NOT validated here — they're
//   mem0 (or other memory-plugin) implementation details and now live
//   in the active plugin. `.passthrough()` preserves whatever the user
//   wrote so an upgrade doesn't drop their values; the plugin re-parses
//   and self-degrades on schema mismatch.

// ── Top-level config ──
// ── external MCP server config (Claude Code-style client) ──
//   lucky is an MCP *client*: it connects to user-configured external servers
//   and injects their tools into the agent. Format mirrors Claude Code's
//   .mcp.json — stdio is inferred from `command`, http/sse carry `type`.
const McpServerStdioSchema = z.object({
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
})
const McpServerHttpSchema = z.object({
  url: z.string(),
  headers: z.record(z.string(), z.string()).optional(),
  /** Set to "oauth" for servers requiring OAuth 2.1 authorization. */
  auth: z.enum(['oauth']).optional(),
})
export const McpServerSchema = z.union([McpServerStdioSchema, McpServerHttpSchema])
export type McpServerSpec = z.infer<typeof McpServerSchema>

/** Provider map schema, extracted so `services/providers.ts` can validate
 *  a single provider without round-tripping through the full config schema. */
export const ProvidersRecordSchema = z.record(z.string(), ProviderSchema)

export const LuckyConfigSchema = z.object({
  /** Schema version — bump when a migration is added (`migrations.ts`).
   *  Stored on disk so a load can detect an older file and migrate it
   *  forward. Defaults flow from `createDefaultConfig()` (`defaults.ts`),
   *  not from Zod — this schema is a pure validator + type source. */
  configVersion: z.number().int().nonnegative(),
  /** LLM provider definitions. Empty by default — bootstrap prompts the
   *  user to add one on first run (or via the settings UI). */
  models: z.object({
    providers: ProvidersRecordSchema,
  }),
  /** REST / WebSocket server config */
  api: z.object({ port: z.number().int().positive() }),
  /** Agent engine selection: a built-in adapter id (`dsh`) or the name of an
   *  installed package exporting `createProvider` for the agent contract. */
  agent: z.object({ runtime: z.string().default('dsh') }),
  /** Default selections. Empty `primary` means "not chosen yet" — the
   *  agent layer treats this as "no default, prompt the user". */
  defaults: z.object({
    // No `model` here: the global default model is dsh's own
    // (`ctx.agentDefaultModel`, the agent-default-model settings section), and
    // lucky keeps no copy of it. Every reader goes through
    // `getGlobalDefaultModel()`; every writer through dsh's `saveSelection`.
    /** TTS selection in "provider/model" format, plus the voice registry the
     *  `/api/v1/tts/voices` routes own. */
    tts: z.object({
      primary: z.string(),
      /** provider id → the voices the user added for it. Absent (or empty)
       *  means the provider still offers the built-ins in `@lucky/tts`. */
      voices: z
        .record(
          z.string(),
          z.array(z.object({ id: z.string(), name: z.string(), description: z.string().optional() })),
        )
        .optional(),
      /** engine id → the voice that engine speaks with, for a session whose
       *  persona card names none of its own. */
      engineVoices: z.record(z.string(), z.string()).optional(),
      /** engine id → the preset: the request body template that engine posts
       *  to its provider, with `:text` / `:voice` / `:speed` / `:volume` /
       *  `:pitch` substituted at synthesis time. Absent → the flat
       *  `{ text, voice, … }` body every provider that takes one understands. */
      enginePresets: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
      /** Which decoder turns a compressed engine answer into the PCM a
       *  streaming engine delivers: the bundled wasm one, or ffmpeg — and
       *  ffmpeg is only selectable once its binary is installed. Absent → wasm. */
      decoder: z.enum(['wasm', 'ffmpeg']).optional(),
      /** engine id → how that engine's audio is delivered: `pcm` when the
       *  provider already answers PCM, `transcode` when the server decodes a
       *  container into PCM. Absent → the bytes go out whole, as they always
       *  have. Beside `engineVoices` for the same reason: `edge` has no model
       *  row to hang a delivery choice on, and a provider engine's row is the
       *  provider's data, not the operator's. `rate`/`channels` are the format
       *  the PCM is in — 24000 and 1 when unnamed. */
      engineStreams: z
        .record(
          z.string(),
          z.object({
            mode: z.enum(['pcm', 'transcode']),
            rate: z.number().int().positive().optional(),
            channels: z.number().int().positive().optional(),
          }),
        )
        .optional(),
    }),
    /** Working directory a conversation with no cwd of its own mounts into
     *  (`~` accepted). Empty = the backend process cwd. Only consulted when a
     *  session is created — a dsh header's cwd is immutable. */
    cwd: z.string(),
  }),
  /** One-time EffortCallout dismissal (CC `effortCalloutV2Dismissed` in its
   *  global config). Set when the callout is shown and completed either way,
   *  so it never re-appears for the session's opus-4-6 model. */
  effortCalloutDismissed: z.boolean().optional(),
  /** Session → persona-id binding (single source of truth — new dsh-native
   *  sessions have no legacy session.json row to carry it). */
  personas: z.record(z.string(), z.string()).optional(),
  /** Session → conversation-list UI state the log cannot carry (pin order,
   *  group, cli type). Same single-source pattern as `personas`. */
  sessionMeta: z.record(z.string(), z.record(z.string(), z.any())).optional(),
  /** Provider → coding-plan usage query. Same single-source pattern as
   *  `personas`: the dsh settings section durably holds provider profiles but
   *  its schema drops any key it does not declare, so lucky-only provider
   *  extensions cannot ride the provider row. */
  providerUsage: z.record(z.string(), UsageScriptSchema).optional(),
  /** Context-compaction behaviour. All values are user-tunable from
   *  `~/.lucky/config.json` — the agent reads them per turn and
   *  never assumes defaults in code paths. */
  compaction: z.object({
    /** Token budget for the kept-tail block. The compressor walks back
     *  from the latest message, summing tokens (BPE estimate), until
     *  this budget is filled. Token-based (not message-count) because
     *  one tool result can be 8K tokens and four messages can be 100. */
    keepRecentTokens: z.number().int().positive(),
    /** Token cap on the LLM-generated summary. Truncated defensively
     *  if the model runs long. Token-based — chars and tokens diverge
     *  ~4× across languages. */
    summaryMaxTokens: z.number().int().positive(),
    /** When a tool message's text content exceeds this length, the
     *  compressor replaces it with a one-line placeholder before sending
     *  the older slice to the summariser. The full text stays in the
     *  session log — only the summary input is trimmed. */
    toolOutputTrimChars: z.number().int().positive(),
    /** Trigger: fraction of context window that fires the compression
     *  flow (trim tool output, protect head/tail, LLM-summarise the
     *  middle, flush as user message). 0.50 keeps the stable
     *  system-prompt prefix cache-hot. */
    threshold: z.number().min(0.1).max(0.95),
    /** Tool/Human message content (text or base64 image) above this size
     *  is externalised to ~/.lucky/file-history/<sid>/__blobs__/<sha1>;
     *  the message itself keeps a small {blob,mime,size} reference. */
    blobExternalizeBytes: z.number().int().nonnegative(),
    /** Hermes parity: seconds the summary LLM is in cooldown after a
     *  failed compaction. Subsequent auto-compaction attempts return
     *  messages unchanged until the cooldown expires. Manual /compact
     *  bypasses this (force=true). */
    cooldownSeconds: z.number().positive(),
    /** Anti-thrash trip: consecutive no-op compactions before automatic
     *  compaction is blocked. Hermes `_ineffective_compression_count >= N`
     *  parity. */
    ineffectiveTripThreshold: z.number().int().positive(),
    /** Anti-thrash trip: consecutive truncation-fallback compactions
     *  before automatic compaction is blocked. Hermes
     *  `_fallback_compression_streak >= N` parity. */
    fallbackStreakTripThreshold: z.number().int().positive(),
  }),
})

export type LuckyConfig = z.infer<typeof LuckyConfigSchema>
export type Model = z.infer<typeof ModelSchema>
export type Provider = z.infer<typeof ProviderSchema>
export type Persona = z.infer<typeof PersonaSchema>

/** The persona fields a card / preview renders — the contract minus the
 *  voice, live2d and avatar payloads. */
export type PersonaCard = Pick<Persona, 'id' | 'name' | 'character' | 'traits' | 'backstory'>
