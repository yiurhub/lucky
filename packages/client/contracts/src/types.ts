// Types shared between Main, Preload, and Renderer

import type { AdapterMeta, ProviderIconItem, RegistryHit, RegistrySource, SearchSourceError } from '@lucky/registry'
import type { ClickAction, Live2DConfig, McpServerSpec as McpInstallSpec } from '@lucky/settings'
import type { MessagePage, SessionMessage } from '@lucky/session'

export type { ProviderFormConfig, ProviderFormOption, ProviderUsageConfig } from '@lucky/registry'

// Click interaction is driven by `Live2DConfig.clickActions`, a map of
// Cubism Part id → ClickAction. ClickAction plays an expression (or a cycle
// list) and/or briefly "blips" Cubism params (set → hold → restore). The
// renderer resolves the clicked drawable's parent Part and walks the chain
// leaf→root for the first configured ancestor.
//
// Both contracts are the persona schema's own types, taken by import.

/** Map form: categories (emotions/outfits/...) → list of names. The renderer
 *  unions all values into one registry; categories only help the model choose
 *  the right expression in its system prompt. */
export type ExpressionRegistry = Live2DConfig['expressions']

/**
 * Cubism runtime config consumed by the renderer. The runtime drives
 * ParamAngleX/Y/Z, ParamBreath, ParamEye* and the physics params every frame —
 * the renderer must not write those (a manual write is overwritten); it
 * registers expressions, plays motions, and blips the params a click action
 * names.
 */
export type { ClickAction, Live2DConfig }

/** The persona contract, taken from the backend's own schema: `character`,
 *  `traits` and `backstory` are all optional there — a persona file may carry
 *  none of them, and nothing writes `backstory` today. Consumers that render a
 *  string default it themselves. */
export type { Persona } from '@lucky/settings'

/** One transcript row — the backend's own `SessionMessage`, taken by import.
 *  The renderer consumes it directly for the SessionDetail modal. */
export type { SessionMessage }

/** One cursor-paged window of a session's transcript — the backend's page
 *  shape over its own message rows. `oldest_cursor` feeds the next `before`
 *  fetch; `anchor_message_id` fetches a window centred on a message. */
export type MessageCursorPage = MessagePage<SessionMessage>

/** dsh's trajectory record kinds and the aggregated per-session stats — the
 *  server's own declarations, taken by import rather than mirrored here. */
export type { SessionListItem, SessionStats, TrajectoryKind } from '@lucky/session'

/** The registry contract — source rows, search hits, the adapter catalog and
 *  the MCP install spec — is the backend's own declaration, taken by import
 *  rather than mirrored here. */
export type { AdapterMeta, McpInstallSpec, ProviderIconItem, RegistryHit, RegistrySource, SearchSourceError }

/** A RegistrySource plus its current on/off state — what the manage-sources
 *  modal reads and writes back. */
export type ManageableSource = RegistrySource & { enabled: boolean }

/** Read-path result envelope (the write-path BackendResult counterpart):
 *  success carries the body, failure carries the HTTP status — `status: 0`
 *  means the fetch itself failed (backend unreachable). */
export type BackendEnvelope<T> =
  { ok: true; data: T } | { ok: false; status: number; error?: string; needsAuth?: boolean }

/** Pre-install preview of a registry skill — files fetched through the
 *  source adapter without touching disk. `contents` rides only for text
 *  files ≤64KB; oversized or binary entries carry the path alone. */
export interface SkillPreview {
  kind: 'skill'
  id: string
  registryId: string
  source: string
  files: Array<{ path: string; contents?: string }>
  frontmatter: Record<string, unknown>
  body: string
}

/** Pre-install preview of an MCP server — official-registry entry detail or
 *  a built-in catalog row, plus the resolved install spec when one exists.
 *  `icon` is an absolute http(s) image URL when a source carries one — the
 *  official registry's server schema has no icon field today, so it's
 *  usually absent and the frontend falls back to a letter tile. */
export interface McpPreview {
  kind: 'mcp'
  id: string
  registryId: string
  name: string
  icon?: string
  title?: string
  description?: string
  version?: string
  readme?: string
  repositoryUrl?: string
  remotes?: Array<{ type?: string; url: string }>
  packages?: Array<{ registryType?: string; identifier?: string; runtimeHint?: string }>
  installCommand?: string
  spec?: McpInstallSpec
  transport?: string
  auth?: string
}

/** Deep preview of one provider (+ optional pinned model) from a catalog
 *  source. `siblingModels` is capped at 50 rows. */
export interface ProviderPreview {
  kind: 'provider'
  providerId: string
  providerName: string
  baseUrl?: string
  api?: string
  docsUrl?: string
  websiteUrl?: string
  /** Preset icon-registry name or absolute http(s) URL; the frontend falls
   *  back to a letter tile when it can't resolve the value. */
  icon?: string
  /** Backend-relative URL of a source-served icon (cc-switch extraction). */
  iconUrl?: string
  iconColor?: string
  model?: {
    id: string
    name: string
    contextWindow?: number
    maxTokens?: number
    input?: string[]
    output?: string[]
    toolCall?: boolean
    cost?: { input: number; output: number; cacheRead?: number; cacheWrite?: number }
  }
  siblingModels: Array<{ id: string; name?: string; contextWindow?: number; maxTokens?: number }>
}

export type RegistryPreview = SkillPreview | McpPreview | ProviderPreview

/** One icon option served by a provider source (local cc-switch extraction). */
export interface ProviderIconOption extends ProviderIconItem {
  /** Backend-relative URL of the icon bytes, resolved by the API layer. */
  iconUrl?: string
}

/** Host-owned fields the desktop shell persists in `~/.lucky/live2d-config.json`.
 *  Everything else in {@link Settings} is client preference and lives in the
 *  window origin's own storage. */
export interface ShellSettings {
  sessionId: string
  /** The one address this client talks to: the backend's origin. The shell
   *  resolves it once — a configured remote origin, else the bundled backend's
   *  loopback port — and a browser reads the origin that served the page. There
   *  is no second field to disagree with it: "remote" is not a separate mode,
   *  it is simply a `baseUrl` that is not loopback. Optional: the desktop
   *  settings file omits it for a bundled install, and the shell resolves the
   *  effective origin at boot. */
  baseUrl?: string
  alwaysOnTop: boolean
  /** Desktop shell: the Live2D pet window was hidden from the tray menu —
   *  kept hidden across launches until shown again. */
  petHidden?: boolean
}

/** The settings view every panel renders: client preferences over the host's
 *  fields. */
export interface Settings extends ShellSettings {
  // TTS preferences live ENTIRELY on the renderer side — the backend's
  // ~/.lucky/config.json carries the engines, the voice registry and each
  // engine's voice, none of which are per-window preferences. What a window
  // owns is how the pet speaks: whether it speaks, how fast and how loud.
  ttsEnabled: boolean
  autoPlayTTS: boolean
  /** How loud the pet speaks (0..1), sent with every synthesis request. */
  ttsVolume: number
  /** How fast the pet speaks (0.5..2), sent with every synthesis request. */
  ttsSpeed: number
  /** Voice input (registered STT provider): press the hotkey to dictate a
   *  chat message. In the desktop shell a modifier combo is registered OS-wide
   *  (toggle start/stop, no pet focus needed); a bare key works only while
   *  the pet window is focused. Optional — absent = defaults. */
  voiceInput?: {
    enabled: boolean
    /** Model id from the registered STT provider plugins; empty = provider default. */
    modelId: string
    /** Activation hotkey — a single key ("t") or a modifier combo
     *  ("ctrl+shift+v", "meta+k"). A combo registers globally in the
     *  desktop shell; a bare key stays window-local. Modifiers and the key
     *  itself are all matched case-insensitively; the renderer's capture UI
     *  emits canonical lowercase strings. */
    hotkey: string
    /** When true, the recognized text is sent through the chat pipeline
     *  the moment recognition ends. When false, the text stays in the
     *  input box for editing before the user sends it manually. */
    autoSend: boolean
  }
  /** Idle timeout (ms) for the chat input box — auto-closes after this
   *  many ms without a keystroke while the input is open. */
  chatInputIdleMs: number
  /** Live2D hotkey bindings (VTube Studio parity). Each entry fires a
   *  motion group or expression when the key combo is pressed while
   *  the pet window is focused. `key` uses Electron accelerator
   *  format ('ctrl+1', 'shift+f1', 'a'). `scope: 'window'` (default)
   *  fires only when the pet window has focus; `'global'` registers
   *  a system-wide hotkey via Electron's `globalShortcut`. */
  live2dHotkeys?: {
    enabled: boolean
    bindings: Array<{
      key: string
      action: { kind: 'motion'; name: string } | { kind: 'expression'; name: string; mode?: 'replace' | 'stack' }
      scope?: 'window' | 'global'
    }>
  }
}

export interface ModelInfo {
  id: string
  name: string
}

export interface Live2DModelMotion {
  group: string
  index: number
  label: string
}

export interface Live2DModelExpression {
  name: string
  file: string
}

export interface Live2DModelResources {
  motions: Live2DModelMotion[]
  expressions: Live2DModelExpression[]
  parts: Array<{ id: string; name?: string }>
}
