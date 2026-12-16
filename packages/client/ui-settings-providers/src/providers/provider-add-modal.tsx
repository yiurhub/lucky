// Provider add/edit modal — single form for every generator kind.
// Reuses the same patch-bay primitives as the TTS engine create modal
// (<ChannelStrip>, .tce-layout, .tce-preview-*). Three entry modes:
// custom (empty), catalog (pre-filled from CatalogSearch), edit (pre-
// filled from an existing local provider).
//
// Universal generator kinds — every Model declares a `kind` from
// KIND_OPTIONS; the picker drives both the visible field set AND the
// derived input/output modality arrays written into providers.json. A
// single Provider can mix kinds.

import { useEffect, useRef, useState } from 'react'
import { Button, Field, TextInput, Dropdown, ChannelStrip } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { ProviderIcon, isCustomIconSource } from '@lucky/ui-components/provider-icon.js'
import { IconPicker } from '@lucky/ui-components/icon-picker.js'
import { FormModal } from '@lucky/ui-components/form-modal/index.js'
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js'
import { useSaveAction } from '@lucky/client-runtime/hooks/use-save-action.js'
import { ttsEngines, updateTtsEngine } from '@lucky/client-runtime/apis/tts.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import type { CatalogHit } from '@lucky/ui-settings-tools/tools/hub-search.js'
import css from '../providers-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { ProviderPresetSelector, type ProviderPreset } from './provider-preset-selector'
import { addProvider, updateProvider } from '@lucky/client-runtime/apis/providers.js'

const sc = makeScoped(css)

type EntryMode = 'custom' | 'catalog' | 'edit'

/** Modality union — kept in lock-step with the backend Zod enum. Adding
 *  a new generator kind = adding the modality here, on the backend
 *  enum, and to KIND_OPTIONS below. */
export type Modality = 'text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding'
export const ALL_MODALITIES: readonly Modality[] = ['text', 'tts', 'image', 'audio', 'video', 'embedding']

/** High-level generator kind — every Model in a Provider pins ONE
 *  kind. The kind drives the field set AND the input/output
 *  modalities the runtime sees. */
export type ModelKind = 'chat' | 'vision' | 'tts' | 'image' | 'video' | 'audio' | 'embedding'

export const KIND_OPTIONS: readonly {
  value: ModelKind
  label: string
  sub: string
  input: Modality[]
  output: Modality[]
}[] = [
  { value: 'chat', label: 'Chat LLM', sub: 'text → text', input: ['text'], output: ['text'] },
  { value: 'vision', label: 'Vision LLM', sub: 'text+image → text', input: ['text', 'image'], output: ['text'] },
  { value: 'tts', label: 'TTS', sub: 'text → audio', input: ['tts'], output: ['audio'] },
  { value: 'image', label: 'Image gen', sub: 'text → image', input: ['text'], output: ['image'] },
  { value: 'video', label: 'Video gen', sub: 'text → video', input: ['text'], output: ['video'] },
  { value: 'audio', label: 'Audio gen', sub: 'text → audio (非 TTS)', input: ['text'], output: ['audio'] },
  { value: 'embedding', label: 'Embedding', sub: 'text → vector', input: ['text'], output: ['embedding'] },
]

const KIND_BY_VALUE: Record<ModelKind, (typeof KIND_OPTIONS)[number]> = Object.fromEntries(
  KIND_OPTIONS.map(k => [k.value, k]),
) as Record<ModelKind, (typeof KIND_OPTIONS)[number]>

/** Modality picker items for the input/output multi-selects. */
const MODALITY_ITEMS: Array<{ value: string; label: string }> = ALL_MODALITIES.map(m => ({ value: m, label: m }))

/** Coerce a catalog/edit source's string[] to a validated Modality[],
 *  falling back when empty/absent so a row never lands without input. */
function toModalities(arr: readonly string[] | undefined, fallback: Modality[]): Modality[] {
  if (!arr || arr.length === 0) return fallback
  const valid = arr.filter((s): s is Modality => (ALL_MODALITIES as readonly string[]).includes(s))
  return valid.length > 0 ? valid : fallback
}

/** Toggle one modality in a list - the multi-select Dropdown's onToggle. */
function toggleModality(arr: Modality[], v: Modality): Modality[] {
  return arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v]
}

/** Best-effort: derive a ModelKind from the modalities reported by
 *  the catalog. Used to pre-fill the kind picker on a catalog hit so
 *  the user's row matches the source's intent. */
function inferKind(input: readonly string[], output: readonly string[] = []): ModelKind {
  const ins = new Set(input)
  const outs = new Set(output)
  if (ins.has('tts')) return 'tts'
  if (ins.has('image') && ins.has('text')) return 'vision'
  if (outs.has('image')) return 'image'
  if (outs.has('video')) return 'video'
  if (outs.has('audio')) return 'audio'
  if (outs.has('embedding')) return 'embedding'
  if (ins.has('text')) return 'chat'
  return 'chat'
}

interface ModelRow {
  id: string
  name: string
  kind: ModelKind
  /** Explicit input/output modalities — the source of truth written into
   *  providers.json. The kind picker seeds these; the tags override per model. */
  input: Modality[]
  output: Modality[]
  /** LLM-style fields — used for chat/vision (and as a context hint
   *  for image generators that support image size). */
  contextWindow: string
  maxTokens: string
  /** Generation endpoint URL — used for tts/image/video/audio where
   *  the model's main contract is an HTTP POST. Optional for LLM
   *  kinds (which only need baseUrl at the provider level). */
  url: string
  /** The speech engine's own settings, which live in the engine store rather
   *  than on the model: how it streams, and the request body it posts. Only a
   *  `tts` row carries them. */
  stream: '' | 'pcm' | 'transcode'
  rate: string
  channels: string
  preset: string
  costInput: string
  costOutput: string
  costCacheRead: string
  costCacheWrite: string
}

/** How one speech engine synthesizes: the empty value is whole-file playback,
 *  `pcm` is a provider answering raw PCM itself, `transcode` is the server
 *  decoding a compressed answer. */
const STREAM_MODES: Array<{ value: '' | 'pcm' | 'transcode'; label: string; sub: string }> = [
  { value: '', label: '关', sub: '整段播放' },
  { value: 'pcm', label: 'PCM', sub: 'provider 直出 PCM' },
  { value: 'transcode', label: '转码', sub: '服务端解码' },
]

/** The preset editor's text as the object the backend stores: `undefined` for
 *  empty (no template, so the flat body goes out), `null` for text that is not
 *  a JSON object — the save refuses that rather than posting something the
 *  provider cannot read. */
function parsePreset(text: string): Record<string, unknown> | undefined | null {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  try {
    const value = JSON.parse(trimmed) as unknown
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
    return value as Record<string, unknown>
  } catch {
    return null
  }
}

const EMPTY_MODEL: ModelRow = {
  id: '',
  name: '',
  kind: 'chat',
  input: ['text'],
  output: ['text'],
  contextWindow: '',
  maxTokens: '',
  url: '',
  stream: '',
  rate: '24000',
  channels: '1',
  preset: '',
  costInput: '',
  costOutput: '',
  costCacheRead: '',
  costCacheWrite: '',
}

interface ExistingProvider {
  id: string
  displayName: string
  baseUrl: string
  api: string
  apiKey: string
  icon?: string
  iconColor?: string
  category?: string
  apiKeyField?: string
  providerType?: string
  websiteUrl?: string
  models: {
    id: string
    name: string
    input: Modality[]
    output?: Modality[]
    contextWindow?: number
    maxTokens?: number
    url?: string
    cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
  }[]
}

export interface ProviderAddPayload {
  name: string
  baseUrl: string
  apiKey: string
  api: string
  displayName?: string
  icon?: string
  iconColor?: string
  category?: string
  apiKeyField?: string
  providerType?: string
  websiteUrl?: string
  models: {
    id: string
    name: string
    input: Modality[]
    output?: Modality[]
    contextWindow?: number
    maxTokens?: number
    url?: string
    cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
  }[]
}

interface ProviderAddModalProps {
  open: boolean
  catalogPick?: CatalogHit | null
  editing?: ExistingProvider | null
  existingNames: string[]
  onClose: () => void
  onSaved: (provider: ProviderAddPayload) => Promise<void>
}

/** cc-switch `ClaudeApiFormat` union verbatim — the four wire formats the
 *  provider speaks. No invented trio: values mirror cc-switch `types.ts`. */
const API_OPTIONS = [
  { value: 'anthropic', label: 'Anthropic Messages', sub: '原生' },
  { value: 'openai_chat', label: 'OpenAI Chat Completions', sub: '兼容 · 多数网关' },
  { value: 'openai_responses', label: 'OpenAI Responses API', sub: '需转换' },
  { value: 'gemini_native', label: 'Gemini Native generateContent', sub: '需转换' },
]

/** cc-switch `ProviderCategory` union — the eight-way vendor classification
 *  shared by both frontends. The form exposes it as a manual dropdown; preset /
 *  catalog picks still derive it (useProviderCategory parity), but the user
 *  can override right after the fill. Values mirror cc-switch `types.ts`. */
const CATEGORY_OPTIONS: { value: string; label: string; sub: string }[] = [
  { value: 'official', label: '官方', sub: '直连官方 API' },
  { value: 'cn_official', label: '国内官方', sub: '仅需 API Key' },
  { value: 'cloud_provider', label: '云服务商', sub: 'AWS Bedrock 等云托管' },
  { value: 'aggregator', label: '聚合服务', sub: '只需 API Key' },
  { value: 'third_party', label: '第三方', sub: '需 Key + 请求地址' },
  { value: 'custom', label: '自定义', sub: '手动填写全部字段' },
  { value: 'omo', label: 'OMO', sub: 'Oh My OpenCode' },
  { value: 'omo-slim', label: 'OMO Slim', sub: 'Oh My OpenCode Slim' },
]

/** cc-switch `getCategoryHint` vocabulary — the four auth combos: official (no
 *  key), cn_official / aggregator (key only, endpoint preset), third_party (key
 *  + endpoint), custom (everything manual); cloud_provider rides the managed-
 *  account path and omo / omo-slim are the OpenCode-native configs. */
const CATEGORY_HINTS: Record<string, string> = {
  official: '💡 官方服务商 · 直连官方 API',
  cn_official: '💡 国内官方 · 只需填写 API Key，请求地址已预设',
  cloud_provider: '💡 云服务商 · 托管账号认证（如 AWS Bedrock），无需 API Key',
  aggregator: '💡 聚合服务 · 只需填写 API Key 即可使用',
  third_party: '💡 第三方 · 需要填写 API Key 和请求地址',
  custom: '💡 自定义配置需手动填写所有必要字段',
  omo: '💡 OMO 配置管理 Agent 模型分配（oh-my-opencode 兼容）',
  'omo-slim': '💡 OMO Slim · Oh My OpenCode 精简配置',
}

function categoryHint(category?: string): string {
  return category && CATEGORY_HINTS[category] ? CATEGORY_HINTS[category] : '💡 分类决定认证字段组合 · 可随时调整'
}

/** cc-switch `ClaudeApiKeyField` — the two Anthropic auth slots. Meaningful for
 *  anthropic-messages providers (which header the API key authenticates); the
 *  selector hides for the other protocols. */
type ApiKeyField = 'ANTHROPIC_AUTH_TOKEN' | 'ANTHROPIC_API_KEY'
const API_KEY_FIELD_OPTIONS: { value: ApiKeyField; label: string; sub?: string }[] = [
  { value: 'ANTHROPIC_AUTH_TOKEN', label: 'ANTHROPIC_AUTH_TOKEN', sub: '（默认）' },
  { value: 'ANTHROPIC_API_KEY', label: 'ANTHROPIC_API_KEY' },
]

export function ProviderAddModal({
  open,
  catalogPick,
  editing,
  existingNames,
  onClose,
  onSaved,
}: ProviderAddModalProps): React.JSX.Element | null {
  const entryMode: EntryMode = editing ? 'edit' : catalogPick ? 'catalog' : 'custom'
  const [name, setName] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [icon, setIcon] = useState('')
  const [iconColor, setIconColor] = useState('')
  const [category, setCategory] = useState('')
  const [websiteUrl, setWebsiteUrl] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [api, setApi] = useState('openai_chat')
  const [apiKey, setApiKey] = useState('')
  // Anthropic auth slot (cc-switch ClaudeApiKeyField): which header the key
  // authenticates. Only meaningful (and only sent) for anthropic-messages.
  const [apiKeyField, setApiKeyField] = useState<ApiKeyField>('ANTHROPIC_AUTH_TOKEN')
  // Vendor-type marker (cc-switch providerType parity) — round-trips through
  // stores that carry it; not surfaced as a field (cc-switch keeps it internal).
  const [providerType, setProviderType] = useState('')
  const [models, setModels] = useState<ModelRow[]>([{ ...EMPTY_MODEL }])
  // A tts row's engine settings are the engine store's, not the model's: seed
  // them from it whenever the form opens on a provider (fetch once per open,
  // not on every provider-id keystroke).
  const engineMapRef = useRef<Map<string, Awaited<ReturnType<typeof ttsEngines>>['engines'][number]>>(new Map())
  const [engineMapVersion, setEngineMapVersion] = useState(0)
  const nameRef = useRef(name)
  nameRef.current = name
  useEffect(() => {
    if (!open) {
      engineMapRef.current = new Map()
      setEngineMapVersion(0)
      return
    }
    let cancelled = false
    void ttsEngines()
      .then((info) => {
        if (cancelled) return
        engineMapRef.current = new Map(info.engines.map(e => [e.id, e]))
        setEngineMapVersion(v => v + 1)
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [open])
  useEffect(() => {
    const byId = engineMapRef.current
    if (!open || byId.size === 0) return
    const provider = nameRef.current.trim()
    setModels(rows => rows.map((r) => {
      if (r.kind !== 'tts' || !r.id.trim()) return r
      const engine = byId.get(`${provider}/${r.id.trim()}`)
      if (!engine) return r
      return {
        ...r,
        preset: engine.preset ? JSON.stringify(engine.preset, null, 2) : '',
        stream: engine.stream ?? '',
        rate: String(engine.rate ?? 24000),
        channels: String(engine.channels ?? 1),
      }
    }))
  }, [open, name, engineMapVersion])
  // Quick-fill preset state — mirrors cc-switch's selectedPresetId + derived
  // category. 'custom' = blank entry; a preset id = quick-fill applied.
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null)
  // Icon strip: collapsed to a single big icon by default; clicking it
  // reveals the search + icon grid inline below.
  const [iconPickerOpen, setIconPickerOpen] = useState(false)
  const iconFileRef = useRef<HTMLInputElement | null>(null)

  /** Turn a picked file into the provider's `icon` value. Inline (data URL) so
   *  one string still carries the art through every store; the cap keeps the
   *  provider list payload small. */
  function pickIconFile(file: File | undefined): void {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      bus.emit('ui:toast', { text: '图标需要是图片文件', durationMs: 4000 })
      return
    }
    if (file.size > 256 * 1024) {
      bus.emit('ui:toast', { text: '图标不能超过 256 KB', durationMs: 4000 })
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') setIcon(reader.result)
    }
    reader.onerror = () => { bus.emit('ui:toast', { text: '读取图片失败', durationMs: 4000 }) }
    reader.readAsDataURL(file)
  }

  const { phase, error, submit, reset } = useSaveAction({
    // Default 700/800ms holds — matches persona's beat.
    action: async () => {
      const payload: ProviderAddPayload = {
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
        api: api.trim(),
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
        ...(icon.trim() ? { icon: icon.trim() } : {}),
        ...(iconColor.trim() ? { iconColor: iconColor.trim() } : {}),
        ...(category ? { category } : {}),
        // cc-switch parity: the auth slot only applies to Anthropic endpoints.
        ...(api === 'anthropic' ? { apiKeyField } : {}),
        ...(providerType.trim() ? { providerType: providerType.trim() } : {}),
        ...(websiteUrl.trim() ? { websiteUrl: websiteUrl.trim() } : {}),
        ...modelsToPayload(models),
      }
      const isEdit = entryMode === 'edit'
      const body = {
        baseUrl: payload.baseUrl,
        apiKey: payload.apiKey,
        api: payload.api,
        ...(payload.displayName ? { displayName: payload.displayName } : {}),
        ...(payload.icon ? { icon: payload.icon } : {}),
        ...(payload.iconColor ? { iconColor: payload.iconColor } : {}),
        ...(payload.category ? { category: payload.category } : {}),
        ...(payload.apiKeyField ? { apiKeyField: payload.apiKeyField } : {}),
        ...(payload.providerType ? { providerType: payload.providerType } : {}),
        ...(payload.websiteUrl ? { websiteUrl: payload.websiteUrl } : {}),
        models: payload.models,
      }
      const r = isEdit
        ? await updateProvider(editing?.id ?? name.trim(), body)
        : await addProvider(payload.name, body)
      if ('error' in r) throw new Error(r.error)
      // The engine half of every tts row — how it streams and the body it
      // posts — rides the engine store, which the provider write never
      // touches. Same call the TTS panel's own editor made.
      for (const m of models) {
        if (m.kind !== 'tts' || !m.id.trim()) continue
        const preset = parsePreset(m.preset)
        if (preset === null) throw new Error(`模型 ${m.id.trim()} 的预设不是合法 JSON 对象`)
        const er = await updateTtsEngine(payload.name, m.id.trim(), {
          displayName: m.name.trim() || m.id.trim(),
          preset: preset ?? {},
          stream: m.stream,
          ...(m.stream
            ? { rate: parseIntOrUndef(m.rate) ?? 24000, channels: parseIntOrUndef(m.channels) ?? 1 }
            : {}),
        })
        if (!er.ok) throw new Error(er.error ?? `HTTP ${er.status}`)
      }
      await onSaved(payload)
    },
    onComplete: onClose,
    onError: (msg) => { bus.emit('ui:toast', { text: msg, durationMs: 5000 }) },
  })

  // Quick-fill: a preset fills the whole form and derives the category
  // (cc-switch useProviderCategory parity — never a manual field). 'custom'
  // resets to a blank form with category 'custom'.
  const handlePresetChange = (presetId: string, preset?: ProviderPreset): void => {
    setSelectedPresetId(presetId)
    if (preset) {
      setName(preset.id)
      setDisplayName(preset.name)
      setIcon(preset.iconUrl ?? preset.icon ?? '')
      setIconColor(preset.iconColor ?? '')
      setCategory(preset.category ?? 'custom')
      setWebsiteUrl(preset.websiteUrl ?? '')
      setBaseUrl(preset.baseUrl)
      setApi(preset.api)
      setApiKey('')
      // The preset names the header this provider authenticates with; only fall
      // back when upstream does not specify one.
      setApiKeyField((preset.apiKeyField as ApiKeyField | undefined) ?? 'ANTHROPIC_AUTH_TOKEN')
      setProviderType('')
      setModels(
        preset.models.length > 0
          ? [{ ...EMPTY_MODEL, id: preset.models[0], name: preset.models[0] }]
          : [{ ...EMPTY_MODEL }],
      )
    } else {
      setName('')
      setDisplayName('')
      setIcon('')
      setIconColor('')
      setWebsiteUrl('')
      setBaseUrl('')
      setApi('openai_chat')
      setApiKey('')
      setApiKeyField('ANTHROPIC_AUTH_TOKEN')
      setProviderType('')
      setCategory('custom')
      setModels([{ ...EMPTY_MODEL }])
    }
    reset(true)
  }

  // Re-seed the form on (a) a fresh open or (b) a meaningful change
  // in the editing target. STRING deps instead of the parent-
  // supplied object refs — the parent builds `{ id, displayName, ... }`
  // inline on every render, so a reference dep would re-fire this
  // effect on every parent re-render. The worst case is mid-save:
  //   parent re-render → reset(true) → clobbers phase from 'saving'.
  // Stable string deps keep the effect from re-firing on no-op parent
  // re-renders.
  useEffect(() => {
    if (!open) return
    // A reopen always lands on the form, never mid-way through the icon chooser.
    setIconPickerOpen(false)
    if (editing) {
      setSelectedPresetId(null)
      setName(editing.id)
      setDisplayName(editing.displayName)
      setIcon(editing.icon ?? '')
      setIconColor(editing.iconColor ?? '')
      setCategory(editing.category ?? 'custom')
      setApiKeyField((editing.apiKeyField as ApiKeyField | undefined) ?? 'ANTHROPIC_AUTH_TOKEN')
      setProviderType(editing.providerType ?? '')
      setWebsiteUrl(editing.websiteUrl ?? '')
      setBaseUrl(editing.baseUrl)
      setApi(editing.api)
      setApiKey(editing.apiKey)
      setModels(
        editing.models.map(m => ({
          id: m.id,
          name: m.name,
          kind: inferKind(m.input, m.output),
          input: toModalities(m.input, ['text']),
          output: toModalities(m.output, []),
          contextWindow: m.contextWindow != null ? String(m.contextWindow) : '',
          maxTokens: m.maxTokens != null ? String(m.maxTokens) : '',
          url: m.url ?? '',
          stream: '',
          rate: '24000',
          channels: '1',
          preset: '',
          costInput: m.cost ? String(m.cost.input) : '',
          costOutput: m.cost ? String(m.cost.output) : '',
          costCacheRead: m.cost ? String(m.cost.cacheRead) : '',
          costCacheWrite: m.cost ? String(m.cost.cacheWrite) : '',
        })),
      )
    } else if (catalogPick) {
      setSelectedPresetId(null)
      setName(catalogPick.providerId)
      setDisplayName(catalogPick.providerName)
      setIcon(catalogPick.iconUrl ?? catalogPick.icon ?? '')
      setIconColor(catalogPick.iconColor ?? '')
      setCategory(catalogPick.category ?? 'custom')
      setApiKeyField('ANTHROPIC_AUTH_TOKEN')
      setProviderType('')
      setWebsiteUrl(catalogPick.websiteUrl ?? '')
      setBaseUrl(catalogPick.baseUrl)
      setApi(catalogPick.api)
      setApiKey('')
      const m = catalogPick.model
      setModels([
        {
          id: m.id,
          name: m.name,
          kind: inferKind(m.input, m.output),
          input: toModalities(m.input, ['text']),
          output: toModalities(m.output, []),
          contextWindow: m.contextWindow != null ? String(m.contextWindow) : '',
          maxTokens: m.maxTokens != null ? String(m.maxTokens) : '',
          url: '',
          stream: '',
          rate: '24000',
          channels: '1',
          preset: '',
          costInput: m.cost ? String(m.cost.input) : '',
          costOutput: m.cost ? String(m.cost.output) : '',
          costCacheRead: m.cost ? String(m.cost.cacheRead) : '',
          costCacheWrite: '',
        },
      ])
    } else {
      // Blank manual entry — default to the 'custom' category (cc-switch parity).
      setSelectedPresetId('custom')
      setName('')
      setDisplayName('')
      setIcon('')
      setIconColor('')
      setCategory('custom')
      setWebsiteUrl('')
      setBaseUrl('')
      setApi('openai_chat')
      setApiKey('')
      setApiKeyField('ANTHROPIC_AUTH_TOKEN')
      setProviderType('')
      setModels([{ ...EMPTY_MODEL }])
    }
    // force=true opts out of the saving/success guard so a reopen
    // after a previous save's auto-close clears the residual phase.
    reset(true)
  }, [open, editing?.id, catalogPick?.providerId, catalogPick?.model.id, reset])

  const nameValid = /^[a-zA-Z0-9._-]+$/.test(name.trim())
  const baseValid = /^https?:\/\/[^\s]+/.test(baseUrl.trim())
  const websiteValid = !websiteUrl.trim() || /^https?:\/\/[^\s]+/.test(websiteUrl.trim())
  // cc-switch soft-rule parity: official + cloud_provider ride the no-key path
  // (browser-login / managed-account auth); every other category needs a key on
  // a fresh add. Edits keep the existing key even if left blank.
  const keyRequired = entryMode !== 'edit' && category !== 'official' && category !== 'cloud_provider'
  const apiKeyValid = entryMode === 'edit' || !keyRequired ? true : apiKey.trim().length > 0
  const modelsValid = models.every((m) => {
    const idOk = /^[a-zA-Z0-9._:-]+$/.test(m.id.trim())
    const nameOk = m.name.trim().length > 0
    // Generation kinds (tts / image / video / audio) require a URL
    // because their main contract is an HTTP POST; chat / vision /
    // embedding use the provider's baseUrl + /chat-completions etc.
    const generationKinds: readonly ModelKind[] = ['tts', 'image', 'video', 'audio']
    const needsUrl = generationKinds.includes(m.kind)
    return idOk && nameOk && m.input.length > 0 && (!needsUrl || /^https?:\/\/[^\s]+/.test(m.url.trim()))
  })
  const nameClash = !editing && existingNames.includes(name.trim())
  const canSubmit =
    nameValid && baseValid && websiteValid && apiKeyValid && modelsValid && models.length > 0 && !nameClash

  const engineId = nameValid && models[0]?.id ? `${name.trim()}/${models[0].id.trim()}` : ''
  const nameStatus: 'empty' | 'ok' | 'err' = !name ? 'empty' : nameValid && !nameClash ? 'ok' : 'err'
  const baseStatus: 'empty' | 'ok' | 'err' = !baseUrl ? 'empty' : baseValid ? 'ok' : 'err'
  const apiKeyStatus: 'empty' | 'ok' = apiKey.trim() ? 'ok' : !keyRequired || !!editing ? 'ok' : 'empty'
  const modelsStatus: 'empty' | 'ok' | 'err' = models.length === 0 ? 'empty' : modelsValid ? 'ok' : 'err'

  if (!open) return null
  const idleLabel = entryMode === 'edit' ? '保存' : '添加'

  const title =
    entryMode === 'edit' ? `编辑 ${editing?.id}` : entryMode === 'catalog' ? '从目录添加 Provider' : '添加 Provider'

  return (
    <FormModal
      open
      size="inspector"
      noEnterSubmit
      onClose={onClose}
      title={title}
      phase={phase}
      error={error}
      submit={() => void submit()}
      idleLabel={idleLabel}
      hint={idleLabel}
      idleHint={`点击右下「${idleLabel}」以提交`}
    >
      <div className="tce-layout">
        <div className="tce-edit">
          {iconPickerOpen ? (
            <div className={sc('tce-icon-picker')}>
              <div className={sc('tce-icon-picker-head')}>
                <div>
                  <span className={sc('tce-icon-picker-eyebrow')}>ICON</span>
                  <h3 className={sc('tce-icon-picker-title')}>选择图标</h3>
                </div>
                <Button variant="secondary" onClick={() => { setIconPickerOpen(false) }}>
                  返回表单
                </Button>
              </div>
              {/* Custom source: a local image (inline data URL) or a pasted
                  image URL. Kept ahead of the registry grid so the first
                  choice is the user's own art. */}
              <div className={sc('tce-icon-custom')}>
                <TextInput
                  value={isCustomIconSource(icon) ? icon : ''}
                  placeholder="图片 URL，或 data:image/…"
                  onChange={setIcon}
                  className="is-mono"
                />
                <div className={sc('tce-icon-custom-actions')}>
                  <Button variant="secondary" onClick={() => { iconFileRef.current?.click() }}>
                    上传图片
                  </Button>
                  <Button variant="ghost" onClick={() => { setIcon('') }}>
                    清除
                  </Button>
                </div>
                <input
                  ref={iconFileRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => {
                    pickIconFile(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
              </div>
              <IconPicker
                value={icon.trim() || undefined}
                onValueChange={(i) => {
                  setIcon(i)
                  setIconPickerOpen(false)
                }}
                color={iconColor.trim() || undefined}
              />
            </div>
          ) : (
            <>
              {entryMode === 'custom' ? (
                <ProviderPresetSelector
                  selectedPresetId={selectedPresetId}
                  category={category}
                  onPresetChange={handlePresetChange}
                />
              ) : null}
              <div className="tce-strips">
                <ChannelStrip
                  index="01"
                  label="Provider id"
                  hint="字母 / 数字 / . _ - · 全局唯一 · 编辑时不可改"
                  status={editing ? 'ok' : nameStatus}
                >
                  <TextInput
                    value={name}
                    placeholder="anthropic"
                    onChange={setName}
                    className="is-mono"
                    disabled={!!editing}
                  />
                </ChannelStrip>

                <ChannelStrip
                  index="02"
                  label="显示名称"
                  hint="UI 上展示 · 留空使用 provider id"
                  status={displayName.trim() ? 'ok' : 'empty'}
                >
                  <TextInput value={displayName} placeholder="Anthropic" onChange={setDisplayName} />
                </ChannelStrip>

                <ChannelStrip
                  index="03"
                  label="官网"
                  hint="服务商主页 · 可留空"
                  status={!websiteUrl.trim() ? 'empty' : websiteValid ? 'ok' : 'err'}
                >
                  <TextInput value={websiteUrl} placeholder="https://…" onChange={setWebsiteUrl} className="is-mono" />
                </ChannelStrip>

                <ChannelStrip index="04" label="分类" hint={categoryHint(category)} status={category ? 'ok' : 'empty'}>
                  <Dropdown block value={category || 'custom'} onChange={(v) => { setCategory(v) }} items={CATEGORY_OPTIONS} />
                </ChannelStrip>

                <ChannelStrip
                  index="05"
                  label="Base URL"
                  hint={category === 'official' ? '官方默认端点 · 按需覆盖' : 'provider 的 API endpoint · 必须 http(s)://'}
                  status={baseStatus}
                >
                  <TextInput
                    value={baseUrl}
                    placeholder="https://api.anthropic.com"
                    onChange={setBaseUrl}
                    className="is-mono"
                  />
                </ChannelStrip>

                <ChannelStrip
                  index="06"
                  label="API 协议"
                  hint="anthropic · openai_chat · openai_responses · gemini_native"
                  status="ok"
                >
                  <Dropdown
                    block
                    value={api}
                    onChange={setApi}
                    items={API_OPTIONS}
                  />
                </ChannelStrip>

                <ChannelStrip
                  index="07"
                  label="API Key"
                  hint={
                    category === 'official'
                      ? '官方服务商 · 可留空'
                      : category === 'cloud_provider'
                        ? '云服务商 · 可留空（托管账号认证）'
                        : '保存到 ~/.lucky/providers.json'
                  }
                  status={apiKeyStatus}
                >
                  <TextInput type="password" value={apiKey} placeholder="sk-..." onChange={setApiKey} className="is-mono" />
                </ChannelStrip>

                {api === 'anthropic' ? (
                  <ChannelStrip
                    index="08"
                    label="认证字段"
                    hint="anthropic 协议下 API Key 认证槽 · cc-switch 双认证"
                    status="ok"
                  >
                    <Dropdown block value={apiKeyField} onChange={setApiKeyField} items={API_KEY_FIELD_OPTIONS} />
                  </ChannelStrip>
                ) : null}

                <div className={sc('tce-strip is-empty')}>
                  <div className="tce-strip-rail" aria-hidden>
                    <span className="tce-strip-rail-index">09</span>
                  </div>
                  <div className="tce-strip-body">
                    <div className="tce-strip-head">
                      <span className="tce-strip-label">Models</span>
                      <span className={sc('tce-model-add-group')}>
                        <Button variant="secondary" onClick={() => { setModels([...models, { ...EMPTY_MODEL }]) }}>
                          <Icon name="plus" size={12} /> 添加 model
                        </Button>
                        <span className={`tce-strip-pill is-${modelsStatus}`}>
                          <span className="tce-strip-pill-dot" aria-hidden />
                          {modelsStatus === 'ok' ? 'READY' : modelsStatus === 'err' ? 'INVALID' : 'PENDING'}
                        </span>
                      </span>
                    </div>
                    <div className={sc('tce-models')}>
                      {models.map((m, idx) => (
                        <ModelEditor
                          key={idx}
                          model={m}
                          onChange={(next) => { setModels(models.map((x, i) => (i === idx ? next : x))) }}
                          onRemove={models.length > 1 ? () => { setModels(models.filter((_, i) => i !== idx)) } : undefined}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        <aside className="tce-preview">
          <div className="tce-preview-head">
            <span className="tce-preview-eyebrow">LIVE PREVIEW</span>
            <span className="tce-preview-led">
              <span className={`tce-preview-led-dot ${canSubmit ? 'is-on' : ''}`} />
              <span className="tce-preview-led-label">{canSubmit ? 'READY' : 'STANDBY'}</span>
            </span>
          </div>

          {/* The provider icon lives here, first and large; clicking it swaps
              the left column for the icon chooser. */}
          <button
            type="button"
            className={sc('tce-preview-icon')}
            onClick={() => { setIconPickerOpen(v => !v) }}
            title="选择图标"
            aria-label="选择图标"
            aria-pressed={iconPickerOpen}
          >
            <ProviderIcon
              icon={icon.trim() || undefined}
              name={displayName.trim() || name.trim() || '?'}
              color={iconColor.trim() || undefined}
              size={56}
            />
          </button>

          <div className="tce-preview-block">
            <span className="tce-preview-label">ENGINE ID</span>
            {engineId ? (
              <code className="tce-preview-id-val">{engineId}</code>
            ) : (
              <span className="tce-preview-id-empty">provider / model-id</span>
            )}
          </div>

          <div className="tce-preview-block">
            <span className="tce-preview-label">NAME</span>
            <span className={sc('tce-preview-brand')}>
              <span className="tce-preview-val">
                {displayName.trim() || <span className="tce-preview-empty">（填写后显示）</span>}
              </span>
            </span>
          </div>

          <div className="tce-preview-block">
            <span className="tce-preview-label">CATEGORY</span>
            <span className="tce-preview-val">
              {category || <span className="tce-preview-empty">（选择预设自动设置）</span>}
            </span>
          </div>

          <div className={`tce-preview-block is-${baseStatus}`}>
            <span className="tce-preview-label">ENDPOINT</span>
            <span className="tce-preview-val tce-preview-val-mono">
              {baseUrl.trim() || <span className="tce-preview-empty">https://…</span>}
            </span>
          </div>

          <div className="tce-preview-block">
            <span className="tce-preview-label">API</span>
            <span className="tce-preview-val tce-preview-val-mono">{api}</span>
          </div>

          {api === 'anthropic' ? (
            <div className="tce-preview-block">
              <span className="tce-preview-label">AUTH FIELD</span>
              <span className="tce-preview-val tce-preview-val-mono">{apiKeyField}</span>
            </div>
          ) : null}

          <div className="tce-preview-block">
            <span className="tce-preview-label">KINDS</span>
            <span className="tce-preview-val">
              {[...new Set(models.filter(m => m.id).map(m => m.kind))].join(' · ') || (
                <span className="tce-preview-empty">（添加 model）</span>
              )}
            </span>
          </div>

          <div className="tce-preview-block">
            <span className="tce-preview-label">MODELS</span>
            <span className="tce-preview-val">
              {models.filter(m => m.id).length || <span className="tce-preview-empty">（添加 model）</span>}
              {models.filter(m => m.id).length > 0 ? ' 个' : ''}
            </span>
          </div>
        </aside>
      </div>
    </FormModal>
  )
}

function modelsToPayload(models: ModelRow[]): { models: ProviderAddPayload['models'] } {
  const out = models
    .filter(m => m.id.trim())
    .map((m) => {
      const base: ProviderAddPayload['models'][number] = {
        id: m.id.trim(),
        name: m.name.trim() || m.id.trim(),
        input: m.input,
        ...(m.output.length > 0 ? { output: m.output } : {}),
      }
      // LLM-style kinds (chat / vision) carry context window + max
      // tokens; image / video / audio / embedding also benefit from a
      // max context hint (image-size cap, video-budget cap, etc.) so we
      // propagate it generically.
      const llmLikeKinds: readonly ModelKind[] = ['chat', 'vision', 'image', 'video', 'audio', 'embedding']
      if (llmLikeKinds.includes(m.kind)) {
        const ctx = parseIntOrUndef(m.contextWindow)
        const max = parseIntOrUndef(m.maxTokens)
        if (ctx !== undefined) base.contextWindow = ctx
        if (max !== undefined) base.maxTokens = max
      }
      // Per-call cost — uniform across kinds; units are documented per
      // kind (chat/vision = USD/1M tokens · image = USD/image ·
      // audio = USD/minute · etc.). Generic, no per-kind code paths.
      const costIn = parseFloatOrUndef(m.costInput)
      const costOut = parseFloatOrUndef(m.costOutput)
      const costRead = parseFloatOrUndef(m.costCacheRead)
      const costWrite = parseFloatOrUndef(m.costCacheWrite)
      if (costIn !== undefined || costOut !== undefined || costRead !== undefined || costWrite !== undefined) {
        base.cost = { input: costIn ?? 0, output: costOut ?? 0, cacheRead: costRead ?? 0, cacheWrite: costWrite ?? 0 }
      }
      // Generation kinds carry an HTTP URL; chat / vision / embedding
      // rely on the provider's baseUrl + the OpenAI / Anthropic
      // standard endpoints and don't write a per-model URL.
      if (m.url.trim()) base.url = m.url.trim()
      return base
    })
  return { models: out }
}

function parseIntOrUndef(s: string): number | undefined {
  if (!s.trim()) return undefined
  const n = Number.parseInt(s.trim(), 10)
  return Number.isFinite(n) ? n : undefined
}
function parseFloatOrUndef(s: string): number | undefined {
  if (!s.trim()) return undefined
  const n = Number.parseFloat(s.trim())
  return Number.isFinite(n) ? n : undefined
}

// ── ModelEditor — one row per model. The Kind picker drives both
//    the field set AND the input/output modalities written into
//    providers.json. The same code path renders LLM fields
//    (chat / vision) and generation fields (tts / image / video /
//    audio / embedding); only the visible fields switch per kind.
function ModelEditor({
  model,
  onChange,
  onRemove,
}: {
  model: ModelRow
  onChange: (m: ModelRow) => void
  onRemove?: () => void
}): React.JSX.Element {
  // Generation kinds (anything that's not chat/vision/embedding) need
  // an HTTP endpoint — surface url as a primary field. LLM-style
  // kinds show context/tokens/cost; generation kinds show a leaner
  // field set (url + cost) so the form doesn't ask for context window
  // on a video generator.
  const isLlmLike: boolean = model.kind === 'chat' || model.kind === 'vision'
  // A tts row has two faces: its fields, and the request-body template it
  // posts. The template is a document, so it gets the whole card and a way
  // back rather than a box squeezed between two inputs.
  const [presetOpen, setPresetOpen] = useState(false)
  const presetFields = (() => {
    const parsed = parsePreset(model.preset)
    return parsed === null ? -1 : parsed === undefined ? 0 : Object.keys(parsed).length
  })()
  return (
    <div className={sc(`tce-model is-${model.kind}`)}>
      {presetOpen ? (
        <>
          <div className={sc('tce-model-head')}>
            <button
              type="button"
              className={sc('tce-model-back')}
              onClick={() => { setPresetOpen(false) }}
              title="返回模型设置"
            >
              <Icon name="arrow-left" size={14} /> 返回
            </button>
            <span className={sc('tce-model-back-title')}>
              预设（JSON） · {model.name.trim() || model.id.trim() || '新模型'}
            </span>
            <span className={sc('tce-model-head-spacer')} />
            <span className={sc(`tce-model-back-status${presetFields < 0 ? ' is-err' : ''}`)}>
              {presetFields < 0 ? '不是合法 JSON 对象' : presetFields > 0 ? `${presetFields} 个字段` : '未设置'}
            </span>
          </div>
          <div className={sc('tce-model-row tce-preset-fill')}>
            <Field
              label="请求体模板"
              hint=":text / :voice / :speed / :volume / :pitch 会被替换；留空 = 平铺 body"
            >
              <CodeEditor
                id={`tts-preset-${model.id || 'new'}`}
                language="json"
                value={model.preset}
                onChange={(v) => { onChange({ ...model, preset: v }) }}
                height="320px"
              />
            </Field>
          </div>
        </>
      ) : (
        <>
          <div className={sc('tce-model-head')}>
            <Dropdown
              block
              value={model.kind}
              onChange={(v) => {
                const k = v as ModelKind
                const km = KIND_BY_VALUE[k]
                // Kind is a preset: picking it reseeds the explicit
                // modalities so the tags match the new generator type.
                onChange({ ...model, kind: k, input: [...km.input], output: [...km.output] })
              }}
              items={KIND_OPTIONS as unknown as Array<{ value: string; label: string; sub?: string }>}
            />
            <span className={sc('tce-model-head-spacer')} />
            {onRemove ? (
              <button type="button" className={sc('tce-model-remove')} onClick={onRemove} title="移除">
                <Icon name="trash" size={14} />
              </button>
            ) : null}
          </div>
          <div className="tce-model-row">
            <Field label="id">
              <TextInput
                value={model.id}
                placeholder={model.kind === 'tts' ? 'speech-02-hd' : 'claude-sonnet-4-6'}
                onChange={(v) => { onChange({ ...model, id: v }) }}
                className="is-mono"
              />
            </Field>
            <Field label="显示名称">
              <TextInput
                value={model.name}
                placeholder={model.kind === 'tts' ? 'Speech 02 HD' : 'Claude Sonnet 4.6'}
                onChange={(v) => { onChange({ ...model, name: v }) }}
              />
            </Field>
          </div>
          <div className={sc('tce-model-row tce-model-io')}>
            <Field label="input">
              <Dropdown
                value=""
                items={MODALITY_ITEMS}
                onChange={() => {}}
                multi
                block
                values={model.input}
                onToggle={(v) => { onChange({ ...model, input: toggleModality(model.input, v as Modality) }) }}
                placeholder="input 模态"
              />
            </Field>
            <Field label="output">
              <Dropdown
                value=""
                items={MODALITY_ITEMS}
                onChange={() => {}}
                multi
                block
                values={model.output}
                onToggle={(v) => { onChange({ ...model, output: toggleModality(model.output, v as Modality) }) }}
                placeholder="output 模态"
              />
            </Field>
          </div>
          {isLlmLike ? (
            <>
              <div className="tce-model-row">
                <Field label="context">
                  <TextInput
                    value={model.contextWindow}
                    placeholder="200000"
                    onChange={(v) => { onChange({ ...model, contextWindow: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label="max out">
                  <TextInput
                    value={model.maxTokens}
                    placeholder="8192"
                    onChange={(v) => { onChange({ ...model, maxTokens: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label="cost in $/M">
                  <TextInput
                    value={model.costInput}
                    placeholder="3"
                    onChange={(v) => { onChange({ ...model, costInput: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label="cost out $/M">
                  <TextInput
                    value={model.costOutput}
                    placeholder="15"
                    onChange={(v) => { onChange({ ...model, costOutput: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
              <div className="tce-model-row">
                <Field label="cache read $/M">
                  <TextInput
                    value={model.costCacheRead}
                    placeholder="0.3"
                    onChange={(v) => { onChange({ ...model, costCacheRead: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label="cache write $/M">
                  <TextInput
                    value={model.costCacheWrite}
                    placeholder="3.75"
                    onChange={(v) => { onChange({ ...model, costCacheWrite: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
            </>
          ) : (
            <>
              <div className="tce-model-row">
                <Field label="URL" hint="generation endpoint · http(s)://">
                  <TextInput
                    value={model.url}
                    placeholder="https://api.example.com/v1/tts"
                    onChange={(v) => { onChange({ ...model, url: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
              {model.kind === 'tts' && (
                <>
                  {/* The card's own grid: two columns a row, block controls —
                      the same shape the modality rows above use. */}
                  <div className="tce-model-row">
                    <Field label="流式">
                      <Dropdown
                        block
                        value={model.stream}
                        items={[...STREAM_MODES]}
                        onChange={(v) => { onChange({ ...model, stream: v }) }}
                      />
                    </Field>
                    <Field label="采样率（Hz）">
                      <TextInput
                        value={model.rate}
                        placeholder="24000"
                        onChange={(v) => { onChange({ ...model, rate: v }) }}
                        className="is-mono"
                      />
                    </Field>
                  </div>
                  <div className="tce-model-row">
                    <Field label="声道">
                      <TextInput
                        value={model.channels}
                        placeholder="1"
                        onChange={(v) => { onChange({ ...model, channels: v }) }}
                        className="is-mono"
                      />
                    </Field>
                  </div>
                  {/* The template is a document: its way in spans the row. */}
                  <div className={sc('tce-model-row tce-preset-row')}>
                    <Field label="预设（JSON）">
                      <Button
                        variant={presetFields < 0 ? 'danger' : 'secondary'}
                        onClick={() => { setPresetOpen(true) }}
                      >
                        {presetFields < 0 ? '预设格式有误 · 修正' : '编辑预设（JSON）'}
                      </Button>
                    </Field>
                  </div>
                </>
              )}
              <div className="tce-model-row">
                <Field
                  label="cost in $"
                  hint={
                    model.kind === 'image'
                      ? 'per image'
                      : model.kind === 'video'
                        ? 'per second'
                        : model.kind === 'audio'
                          ? 'per minute'
                          : model.kind === 'embedding'
                            ? 'per 1M tokens'
                            : 'per call'
                  }
                >
                  <TextInput
                    value={model.costInput}
                    placeholder="0.04"
                    onChange={(v) => { onChange({ ...model, costInput: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field
                  label="cost out $"
                  hint={
                    model.kind === 'image'
                      ? 'per image'
                      : model.kind === 'video'
                        ? 'per second'
                        : model.kind === 'audio'
                          ? 'per minute'
                          : model.kind === 'embedding'
                            ? 'per 1M tokens'
                            : 'per call'
                  }
                >
                  <TextInput
                    value={model.costOutput}
                    placeholder="0.04"
                    onChange={(v) => { onChange({ ...model, costOutput: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
