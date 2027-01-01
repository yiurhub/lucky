// Provider add/edit modal — single form for every generator kind.
// Reuses the channel-strip / live-preview shell (ChannelStrip, .tce-layout,
// .tce-preview-*). Three entry modes: custom (empty), catalog (pre-filled
// from CatalogSearch) and edit (pre-filled from an existing local provider).
//
// Universal generator kinds — every Model declares a `kind` from
// KIND_OPTIONS; the picker drives both the visible field set AND the
// derived input/output modality arrays written into the provider row. A
// single Provider can mix kinds.

import { useEffect, useRef, useState } from 'react'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { Button, Field, TextInput, SearchInput, Skeleton, Dropdown, Toggle, ChannelStrip, LoadingIndicator } from '@lucky/ui-primitives'
import type { ProviderIconOption } from '@lucky/contracts/types.js'
import { REASONING_EFFORT_LEVELS } from '@lucky/settings'
import { WIRE_APIS } from '@lucky/providers/presets.js'
import { Icon } from '@lucky/ui-primitives'
import { ProviderIcon, isCustomIconSource } from '@lucky/ui-components/provider-icon.js'
import { IconPicker } from '@lucky/ui-components/icon-picker.js'
import { FormModal } from '@lucky/ui-components/form-modal/index.js'
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js'
import { useSaveAction } from '@lucky/client-runtime/hooks/use-save-action.js'
import { ttsEngines, updateTtsEngine } from '@lucky/client-runtime/apis/tts.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import type { CatalogHit } from '@lucky/ui-settings-tools/tools/hub-search.js'
import css from '@lucky/ui-settings-providers/providers-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useT, type Translate } from '@lucky/client-runtime/i18n.js'
import { categoryHint, ProviderPresetSelector, type ProviderPreset } from './provider-preset-selector'
import { useProviderFormConfig } from './form-config'
import { NS, t } from './locales.js'
import { inspectPreset, presetDiagnosticText } from './template-support.js'
import {
  addProvider,
  discoverProviderModels,
  providerIcons,
  updateProvider,
  type DiscoveredModel,
} from '@lucky/client-runtime/apis/providers.js'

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
  { value: 'audio', label: 'Audio gen', sub: 'text → audio', input: ['text'], output: ['audio'] },
  { value: 'embedding', label: 'Embedding', sub: 'text → vector', input: ['text'], output: ['embedding'] },
]

function kindOptions(t: Translate): (typeof KIND_OPTIONS)[number][] {
  return KIND_OPTIONS.map(k => ({
    ...k,
    label: t(`kindLabel.${k.value}`),
    sub: k.value === 'audio' ? t('kind.audioSub') : t(`kindSub.${k.value}`),
  }))
}

function kindLabel(t: Translate, kind: ModelKind): string {
  return t(`kindLabel.${kind}`)
}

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
   *  the provider row. The kind picker seeds these; the tags override per model. */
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
  /** dsh pi-ai reasoningEfforts: absent inherits the catalog, `false` pins a
   *  non-reasoning model, and the entries are the offered levels + wire values. */
  reasoningEfforts: false | EffortEntry[] | undefined
}

interface EffortEntry {
  level: string
  value: string
}

type ReasoningEffortsValue = false | Record<string, string | null>

const GEMINI_REASONING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const

function reasoningLevelsFor(api: string): { levels: readonly string[]; levelsOnly: boolean } {
  return api === 'gemini_native'
    ? { levels: GEMINI_REASONING_LEVELS, levelsOnly: true }
    : { levels: REASONING_EFFORT_LEVELS, levelsOnly: false }
}

function effortsToEntries(value: ReasoningEffortsValue | undefined): false | EffortEntry[] | undefined {
  if (value === false) return false
  if (value === undefined) return undefined
  return Object.entries(value).map(([level, wire]) => ({
    level,
    value: typeof wire === 'string' ? wire : '',
  }))
}

function entriesToEfforts(entries: EffortEntry[]): Record<string, string | null> {
  return Object.fromEntries(entries.map(({ level, value }) => {
    const wire = value.trim()
    return [level, wire.length === 0 ? null : wire]
  }))
}

function reasoningError(entries: EffortEntry[] | undefined, api: string): string | null {
  if (!Array.isArray(entries)) return null
  const { levels, levelsOnly } = reasoningLevelsFor(api)
  if (entries.length === 0) return t('reasoning.noLevel')
  if (levelsOnly && entries.some(e => !levels.includes(e.level) || (e.level !== 'off' && e.value.trim() !== e.level))) {
    return t('reasoning.geminiLevels')
  }
  if (!entries.some(e => e.level !== 'off')) return t('reasoning.noLevel')
  if (entries.some(e => e.level !== 'off' && e.value.trim().length === 0)) {
    return t('reasoning.emptyValue')
  }
  return null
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
  reasoningEfforts: undefined,
}

/** One discovered endpoint model as a fresh collapsed model row. */
function modelRowFromDiscovered(model: DiscoveredModel): ModelRow {
  const input = toModalities(model.inputModalities ?? ['text'], ['text'])
  const output: Modality[] = ['text']
  return {
    ...EMPTY_MODEL,
    id: model.id,
    name: model.name?.trim() || model.id,
    kind: inferKind(input, output),
    input,
    output,
    contextWindow: model.contextWindow != null ? String(model.contextWindow) : '',
    maxTokens: model.maxTokens != null ? String(model.maxTokens) : '',
  }
}

interface ExistingProvider {
  id: string
  displayName: string
  baseUrl: string
  api: string
  apiKey: string
  icon?: string
  iconUrl?: string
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
    reasoningEfforts?: ReasoningEffortsValue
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
    reasoningEfforts?: ReasoningEffortsValue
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

/** cc-switch `ClaudeApiKeyField` — the two Anthropic auth slots. Meaningful for
 *  anthropic-messages providers (which header the API key authenticates); the
 *  selector hides for the other protocols. */
const DEFAULT_AUTH_FIELD = 'ANTHROPIC_AUTH_TOKEN'

export function ProviderAddModal({
  open,
  catalogPick,
  editing,
  existingNames,
  onClose,
  onSaved,
}: ProviderAddModalProps): React.JSX.Element | null {
  const t = useT(NS)
  // Wire formats, vendor categories and auth slots come from the provider
  // source's extracted form vocabulary; when no source supplies one, the
  // store's own contract ids stand in.
  const formConfig = useProviderFormConfig(open)
  const entryMode: EntryMode = editing ? 'edit' : catalogPick ? 'catalog' : 'custom'
  const [name, setName] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [icon, setIcon] = useState('')
  const [iconUrl, setIconUrl] = useState('')
  const [iconColor, setIconColor] = useState('')
  const [category, setCategory] = useState('')
  const [websiteUrl, setWebsiteUrl] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [api, setApi] = useState('openai_chat')
  const [apiKey, setApiKey] = useState('')
  // Anthropic auth slot (cc-switch ClaudeApiKeyField): which header the key
  // authenticates. Only meaningful (and only sent) for anthropic-messages.
  const [apiKeyField, setApiKeyField] = useState(DEFAULT_AUTH_FIELD)

  const apiFormatSubKeys: Partial<Record<string, string>> = {
    anthropic: 'api.native',
    openai_chat: 'api.compatGateway',
    openai_responses: 'api.needsTransform',
    gemini_native: 'api.needsTransform',
  }
  const apiOptions = formConfig !== undefined
    ? formConfig.apiFormats
    : WIRE_APIS.map(value => ({
      value,
      label: value,
      ...(apiFormatSubKeys[value] ? { sub: t(apiFormatSubKeys[value] ?? '') } : {}),
    }))
  // Category sub-hints are the console's own copy; the option list and labels
  // are the source's. A stored category the current source doesn't list stays
  // selectable so an existing row never loses its value.
  const categorySubKeys: Record<string, string> = {
    official: 'category.officialSub',
    cn_official: 'category.cnOfficialSub',
    cloud_provider: 'category.cloudProviderSub',
    aggregator: 'category.aggregatorSub',
    third_party: 'category.thirdPartySub',
    custom: 'category.customSub',
  }
  const baseCategories = formConfig?.categories ?? [{ value: 'custom', label: t('category.custom') }]
  const categoryItems = category === '' || baseCategories.some(option => option.value === category)
    ? baseCategories
    : [...baseCategories, { value: category, label: category === 'custom' ? t('category.custom') : category }]
  const categoryOptions = categoryItems.map((option) => {
    const subKey = categorySubKeys[option.value]
    return subKey ? { ...option, sub: t(subKey) } : option
  })
  const apiKeyFieldOptions = (formConfig?.authFields ?? [
    { value: 'ANTHROPIC_AUTH_TOKEN', label: 'ANTHROPIC_AUTH_TOKEN' },
    { value: 'ANTHROPIC_API_KEY', label: 'ANTHROPIC_API_KEY' },
  ]).map(option => ({
    ...option,
    ...(option.value === DEFAULT_AUTH_FIELD ? { sub: t('authField.defaultSub') } : {}),
  }))
  // Vendor-type marker (cc-switch providerType parity) — round-trips through
  // stores that carry it; not surfaced as a field (cc-switch keeps it internal).
  const [providerType, setProviderType] = useState('')
  const [models, setModels] = useState<ModelRow[]>([{ ...EMPTY_MODEL }])
  // Indexes of the model cards currently unfolded. A blank row starts open so
  // its required id/name fields are reachable; seeded rows fold to their
  // dsh-style summary line until the user opens them.
  const [expandedModels, setExpandedModels] = useState<Set<number>>(() => new Set([0]))
  // Discovered models from the provider endpoint (dsh's own discovery seam):
  // null while the picker is closed, otherwise the endpoint's candidate list.
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModel[] | null>(null)
  const [pickedModels, setPickedModels] = useState<Set<string>>(() => new Set())
  const [discoverQuery, setDiscoverQuery] = useState('')
  const [discovering, setDiscovering] = useState(false)
  const discoverSeqRef = useRef(0)
  const resetDiscovery = (): void => {
    discoverSeqRef.current++
    setDiscoveredModels(null)
    setPickedModels(new Set())
    setDiscoverQuery('')
    setDiscovering(false)
  }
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
  const setModelExpanded = (index: number, expanded: boolean): void => {
    setExpandedModels((prev) => {
      const next = new Set(prev)
      if (expanded) next.add(index)
      else next.delete(index)
      return next
    })
  }
  const removeModelAt = (index: number): void => {
    setPresetTarget(prev => (prev === null ? null : prev === index ? null : prev > index ? prev - 1 : prev))
    setModels(prev => prev.filter((_, i) => i !== index))
    setExpandedModels((prev) => {
      const next = new Set<number>()
      for (const i of prev) {
        if (i < index) next.add(i)
        else if (i > index) next.add(i - 1)
      }
      return next
    })
  }
  // Icon strip: collapsed to a single big icon by default; clicking it
  // reveals the search + icon grid inline below. The icon list comes from
  // the local provider sources (cc-switch extraction), never a bundled set.
  const [iconPickerOpen, setIconPickerOpen] = useState(false)
  // Model whose card is replaced in place by the request-body template editor.
  const [presetTarget, setPresetTarget] = useState<number | null>(null)
  const [iconOptions, setIconOptions] = useState<ProviderIconOption[] | null>(null)
  const [iconLoading, setIconLoading] = useState(false)
  useEffect(() => {
    if (!open || !iconPickerOpen || iconOptions !== null) return
    let cancelled = false
    setIconLoading(true)
    void providerIcons()
      .then((list) => { if (!cancelled) setIconOptions(list) })
      .catch(() => { if (!cancelled) setIconOptions([]) })
      .finally(() => { if (!cancelled) setIconLoading(false) })
    return () => { cancelled = true }
  }, [open, iconPickerOpen, iconOptions])
  const iconFileRef = useRef<HTMLInputElement | null>(null)

  /** Turn a picked file into the provider's `icon` value. Inline (data URL) so
   *  one string still carries the art through every store; the cap keeps the
   *  provider list payload small. */
  function pickIconFile(file: File | undefined): void {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      bus.emit('ui:toast', { text: t('icon.needImage'), durationMs: 4000 })
      return
    }
    if (file.size > 256 * 1024) {
      bus.emit('ui:toast', { text: t('icon.tooLarge'), durationMs: 4000 })
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setIcon(reader.result)
        setIconUrl('')
      }
    }
    reader.onerror = () => { bus.emit('ui:toast', { text: t('icon.readFailed'), durationMs: 4000 }) }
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
        const preset = inspectPreset(m.preset)
        if (preset.value === null) throw new Error(t('preset.invalidJsonModel', { id: m.id.trim() }))
        if (preset.diagnostic !== null) {
          throw new Error(t('preset.syntaxErrorModel', {
            id: m.id.trim(),
            detail: presetDiagnosticText(preset.diagnostic, t),
          }))
        }
        const er = await updateTtsEngine(payload.name, m.id.trim(), {
          displayName: m.name.trim() || m.id.trim(),
          preset: preset.value ?? {},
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

  // Saving locks only the left edit column — the live preview stays live.
  const editRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (editRef.current !== null) editRef.current.inert = phase === 'saving'
  }, [phase])

  const fetchAvailableModels = async (): Promise<void> => {
    const provider = name.trim()
    const baseURL = baseUrl.trim()
    if (!provider && !baseURL) {
      bus.emit('ui:toast', { text: t('discover.addressRequired'), durationMs: 4000 })
      return
    }
    const seq = ++discoverSeqRef.current
    setDiscovering(true)
    try {
      const response = await discoverProviderModels({
        ...(provider ? { provider } : {}),
        ...(baseURL ? { baseURL } : {}),
        api,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      })
      if (seq !== discoverSeqRef.current) return
      if (!response.ok) {
        bus.emit('ui:toast', { text: t('discover.failed', { error: localizedError(response.error ?? t('common.unknownError')) }), durationMs: 5000 })
        return
      }
      const found = response.data.models
      if (found.length === 0) {
        bus.emit('ui:toast', { text: t('discover.none'), durationMs: 4000 })
        return
      }
      const unique = [...new Map(found.map(model => [model.id, model])).values()]
      const existingIds = new Set(models.map(model => model.id.trim()).filter(Boolean))
      setDiscoveredModels(unique)
      setPickedModels(new Set(existingIds.size === 0
        ? unique.map(model => model.id)
        : unique.filter(model => existingIds.has(model.id)).map(model => model.id)))
      setDiscoverQuery('')
    } catch (e) {
      if (seq === discoverSeqRef.current) {
        bus.emit('ui:toast', {
          text: t('discover.failed', { error: localizedError(e) }),
          durationMs: 5000,
        })
      }
    } finally {
      if (seq === discoverSeqRef.current) setDiscovering(false)
    }
  }

  const toggleDiscovered = (id: string): void => {
    setPickedModels((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Quick-fill: a preset fills the whole form and derives the category
  // (cc-switch useProviderCategory parity — never a manual field). 'custom'
  // resets to a blank form with category 'custom'.
  const handlePresetChange = (presetId: string, preset?: ProviderPreset): void => {
    setSelectedPresetId(presetId)
    resetDiscovery()
    if (preset) {
      setName(preset.id)
      setDisplayName(preset.name)
      setIcon(preset.icon ?? '')
      setIconUrl(preset.iconUrl ?? '')
      setIconColor(preset.iconColor ?? '')
      setCategory(preset.category ?? 'custom')
      setWebsiteUrl(preset.websiteUrl ?? '')
      setBaseUrl(preset.baseUrl)
      setApi(preset.api)
      setApiKey('')
      // The preset names the header this provider authenticates with; only fall
      // back when upstream does not specify one.
      setApiKeyField(preset.apiKeyField ?? DEFAULT_AUTH_FIELD)
      setProviderType('')
      const presetModels = preset.models.length > 0
        ? [{ ...EMPTY_MODEL, id: preset.models[0], name: preset.models[0] }]
        : [{ ...EMPTY_MODEL }]
      setModels(presetModels)
      setExpandedModels(new Set(presetModels.flatMap((m, i) => (m.id.trim() ? [] : [i]))))
    } else {
      setName('')
      setDisplayName('')
      setIcon('')
      setIconUrl('')
      setIconColor('')
      setWebsiteUrl('')
      setBaseUrl('')
      setApi('openai_chat')
      setApiKey('')
      setApiKeyField(DEFAULT_AUTH_FIELD)
      setProviderType('')
      setCategory('custom')
      setModels([{ ...EMPTY_MODEL }])
      setExpandedModels(new Set([0]))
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
    setPresetTarget(null)
    resetDiscovery()
    if (editing) {
      setSelectedPresetId(null)
      setName(editing.id)
      setDisplayName(editing.displayName)
      setIcon(editing.icon ?? '')
      setIconUrl(editing.iconUrl ?? '')
      setIconColor(editing.iconColor ?? '')
      setCategory(editing.category ?? 'custom')
      setApiKeyField(editing.apiKeyField ?? DEFAULT_AUTH_FIELD)
      setProviderType(editing.providerType ?? '')
      setWebsiteUrl(editing.websiteUrl ?? '')
      setBaseUrl(editing.baseUrl)
      setApi(editing.api)
      setApiKey(editing.apiKey)
      const seededModels: ModelRow[] = editing.models.map((m): ModelRow => ({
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
        reasoningEfforts: effortsToEntries(m.reasoningEfforts),
      }))
      setModels(seededModels)
      setExpandedModels(new Set(seededModels.flatMap((m, i) => (m.id.trim() ? [] : [i]))))
    } else if (catalogPick) {
      setSelectedPresetId(null)
      setName(catalogPick.providerId)
      setDisplayName(catalogPick.providerName)
      setIcon(catalogPick.icon ?? '')
      setIconUrl(catalogPick.iconUrl ?? '')
      setIconColor(catalogPick.iconColor ?? '')
      setCategory(catalogPick.category ?? 'custom')
      setApiKeyField(DEFAULT_AUTH_FIELD)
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
          reasoningEfforts: undefined,
        },
      ])
      setExpandedModels(new Set())
    } else {
      // Blank manual entry — default to the 'custom' category (cc-switch parity).
      setSelectedPresetId('custom')
      setName('')
      setDisplayName('')
      setIcon('')
      setIconUrl('')
      setIconColor('')
      setCategory('custom')
      setWebsiteUrl('')
      setBaseUrl('')
      setApi('openai_chat')
      setApiKey('')
      setApiKeyField(DEFAULT_AUTH_FIELD)
      setProviderType('')
      setModels([{ ...EMPTY_MODEL }])
      setExpandedModels(new Set([0]))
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
    const isLlmLike = m.kind === 'chat' || m.kind === 'vision'
    const effortsOk = !isLlmLike || reasoningError(Array.isArray(m.reasoningEfforts) ? m.reasoningEfforts : undefined, api) === null
    return idOk && nameOk && m.input.length > 0 && (!needsUrl || /^https?:\/\/[^\s]+/.test(m.url.trim())) && effortsOk
  })
  const nameClash = !editing && existingNames.includes(name.trim())
  const canSubmit =
    nameValid && baseValid && websiteValid && apiKeyValid && modelsValid && models.length > 0 && !nameClash

  const engineId = nameValid && models[0]?.id ? `${name.trim()}/${models[0].id.trim()}` : ''
  const nameStatus: 'empty' | 'ok' | 'err' = !name ? 'empty' : nameValid && !nameClash ? 'ok' : 'err'
  const baseStatus: 'empty' | 'ok' | 'err' = !baseUrl ? 'empty' : baseValid ? 'ok' : 'err'
  const apiKeyStatus: 'empty' | 'ok' = apiKey.trim() ? 'ok' : !keyRequired || !!editing ? 'ok' : 'empty'
  const modelsStatus: 'empty' | 'ok' | 'err' = models.length === 0 ? 'empty' : modelsValid ? 'ok' : 'err'

  const discoverQueryNorm = discoverQuery.trim().toLowerCase()
  const visibleDiscovered = discoveredModels === null
    ? []
    : discoveredModels.filter(model =>
      discoverQueryNorm === ''
      || model.id.toLowerCase().includes(discoverQueryNorm)
      || (model.name ?? '').toLowerCase().includes(discoverQueryNorm))
  const allVisiblePicked = visibleDiscovered.length > 0 && visibleDiscovered.every(model => pickedModels.has(model.id))
  const listedCandidateIds = new Set((discoveredModels ?? []).map(model => model.id))
  const keptExistingCount = models.filter((model) => {
    const id = model.id.trim()
    return id !== '' && !listedCandidateIds.has(id)
  }).length
  const canAdoptDiscovered = discoveredModels !== null && (pickedModels.size > 0 || keptExistingCount > 0)

  const toggleAllVisibleDiscovered = (): void => {
    setPickedModels((prev) => {
      const next = new Set(prev)
      for (const model of visibleDiscovered) {
        if (allVisiblePicked) next.delete(model.id)
        else next.add(model.id)
      }
      return next
    })
  }

  const adoptDiscoveredModels = (): void => {
    if (discoveredModels === null) return
    const listed = new Set(discoveredModels.map(model => model.id))
    const existingIds = new Set(models.map(model => model.id.trim()).filter(Boolean))
    const kept = models.filter((model) => {
      const id = model.id.trim()
      if (id === '') return false
      return !listed.has(id) || pickedModels.has(id)
    })
    const added = discoveredModels
      .filter(model => pickedModels.has(model.id) && !existingIds.has(model.id))
      .map(model => modelRowFromDiscovered(model))
    const next = [...kept, ...added]
    if (next.length === 0) return
    setModels(next)
    setExpandedModels(new Set())
    setPresetTarget(null)
    setDiscoveredModels(null)
    setPickedModels(new Set())
    setDiscoverQuery('')
  }

  if (!open) return null
  const idleLabel = entryMode === 'edit' ? t('modal.save') : t('modal.add')

  const title =
    entryMode === 'edit' ? t('modal.titleEdit', { id: editing?.id ?? '' }) : entryMode === 'catalog' ? t('modal.titleCatalog') : t('modal.titleAdd')

  return (
    <FormModal
      open
      size="inspector"
      className="tce-provider-modal"
      lockBody={false}
      noEnterSubmit
      onOpenChange={onClose}
      title={title}
      phase={phase}
      error={error}
      onConfirm={() => void submit()}
      confirmDisabled={!canSubmit}
      idleLabel={idleLabel}
      hint={idleLabel}
      idleHint={t('modal.idleHint', { label: idleLabel })}
    >
      <div className="tce-layout">
        <div className="tce-edit" ref={editRef}>
          {iconPickerOpen ? (
            <div className={sc('tce-icon-picker')}>
              <div className={sc('tce-icon-picker-head')}>
                <Button
                  variant="ghost"
                  iconOnly
                  className={sc('tce-icon-picker-back')}
                  onClick={() => { setIconPickerOpen(false) }}
                  title={t('icon.back')}
                  aria-label={t('icon.back')}
                >
                  <Icon name="arrow-left" size={14} />
                </Button>
                <div className={sc('tce-icon-picker-heading')}>
                  <span className={sc('tce-icon-picker-eyebrow')}>{t('form.eyebrowIcon')}</span>
                  <h3 className={sc('tce-icon-picker-title')}>{t('icon.choose')}</h3>
                </div>
                {/* Custom source: a local image (inline data URL) or a pasted
                    image URL, fused into the header row ahead of the grid. */}
                <div className={sc('tce-icon-custom')}>
                  <TextInput
                    value={isCustomIconSource(icon) ? icon : ''}
                    placeholder={t('icon.urlPlaceholder')}
                    onValueChange={(v) => { setIcon(v); setIconUrl('') }}
                    className={`is-mono ${sc('tce-icon-url')}`}
                  />
                  <div className={sc('tce-icon-custom-actions')}>
                    <Button variant="outline" size="field" onClick={() => { iconFileRef.current?.click() }}>
                      {t('icon.upload')}
                    </Button>
                    <Button variant="ghost" size="field" onClick={() => { setIcon(''); setIconUrl('') }}>
                      {t('icon.clear')}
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
              </div>
              <IconPicker
                icons={iconOptions ?? []}
                loading={iconLoading}
                value={icon.trim()}
                onValueChange={(i, url) => {
                  setIcon(i)
                  setIconUrl(url ?? '')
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
                  label={t('form.providerId')}
                  hint={t('form.providerIdHint')}
                  status={editing ? 'ok' : nameStatus}
                >
                  <TextInput
                    value={name}
                    placeholder="anthropic"
                    onValueChange={setName}
                    className="is-mono"
                    disabled={!!editing}
                  />
                </ChannelStrip>

                <ChannelStrip
                  index="02"
                  label={t('form.displayName')}
                  hint={t('form.displayNameHint')}
                  status={displayName.trim() ? 'ok' : 'empty'}
                >
                  <TextInput value={displayName} placeholder="Anthropic" onValueChange={setDisplayName} />
                </ChannelStrip>

                <ChannelStrip
                  index="03"
                  label={t('form.website')}
                  hint={t('form.websiteHint')}
                  status={!websiteUrl.trim() ? 'empty' : websiteValid ? 'ok' : 'err'}
                >
                  <TextInput value={websiteUrl} placeholder="https://…" onValueChange={setWebsiteUrl} className="is-mono" />
                </ChannelStrip>

                <ChannelStrip index="04" label={t('form.category')} hint={categoryHint(category, 'categoryHint.addFallback', t)} status={category ? 'ok' : 'empty'}>
                  <Dropdown block variant="field" value={category || 'custom'} onValueChange={(v) => { setCategory(v) }} items={categoryOptions} />
                </ChannelStrip>

                <ChannelStrip
                  index="05"
                  label={t('form.baseUrl')}
                  hint={category === 'official' ? t('form.baseUrlOfficialHint') : t('form.baseUrlHint')}
                  status={baseStatus}
                >
                  <TextInput
                    value={baseUrl}
                    placeholder="https://api.anthropic.com"
                    onValueChange={setBaseUrl}
                    className="is-mono"
                  />
                </ChannelStrip>

                <ChannelStrip
                  index="06"
                  label={t('form.apiProtocol')}
                  hint="anthropic · openai_chat · openai_responses · gemini_native"
                  status="ok"
                >
                  <Dropdown
                    block
                    variant="field"
                    value={api}
                    onValueChange={setApi}
                    items={apiOptions}
                  />
                </ChannelStrip>

                <ChannelStrip
                  index="07"
                  label={t('form.apiKey')}
                  hint={
                    category === 'official'
                      ? t('form.apiKeyOfficialHint')
                      : category === 'cloud_provider'
                        ? t('form.apiKeyCloudHint')
                        : t('form.apiKeyHint')
                  }
                  status={apiKeyStatus}
                >
                  <TextInput type="password" value={apiKey} placeholder="sk-..." onValueChange={setApiKey} className="is-mono" />
                </ChannelStrip>

                {api === 'anthropic' ? (
                  <ChannelStrip
                    index="08"
                    label={t('form.authField')}
                    hint={t('form.authFieldHint')}
                    status="ok"
                  >
                    <Dropdown block variant="field" value={apiKeyField} onValueChange={setApiKeyField} items={apiKeyFieldOptions} />
                  </ChannelStrip>
                ) : null}

                <div className={sc('tce-strip is-empty')}>
                  <div className="tce-strip-rail" aria-hidden>
                    <span className="tce-strip-rail-index">09</span>
                  </div>
                  <div className="tce-strip-body">
                    <div className="tce-strip-head">
                      <span className="tce-strip-label">{t('form.models')}</span>
                      <span className={sc('tce-model-add-group')}>
                        <Button
                          variant="outline"
                          size="field"
                          disabled={(!name.trim() && !baseUrl.trim())}
                          loading={discovering}
                          title={!name.trim() && !baseUrl.trim() ? t('discover.addressRequired') : undefined}
                          onClick={() => { void fetchAvailableModels() }}
                        >
                          {discovering ? t('discover.fetching') : t('discover.fetch')}
                        </Button>
                        <Button variant="outline" size="field" onClick={() => {
                          setModels([...models, { ...EMPTY_MODEL }])
                          setModelExpanded(models.length, true)
                        }}>
                          <Icon name="plus" size={12} /> {t('form.addModel')}
                        </Button>
                        <span className={`tce-strip-pill is-${modelsStatus}`}>
                          <span className="tce-strip-pill-dot" aria-hidden />
                          {modelsStatus === 'ok' ? 'READY' : modelsStatus === 'err' ? 'INVALID' : 'PENDING'}
                        </span>
                      </span>
                    </div>
                    {discovering && discoveredModels === null ? (
                      <div className={sc('tce-candidates')} role="status" aria-label={t('discover.ariaLoading')} aria-busy="true">
                        <div className={sc('tce-candidates-head')}>
                          <span className={sc('tce-candidates-title')}>{t('discover.candidatesTitle')}</span>
                          <span className={`${sc('tce-candidates-count')} ui-loading-inline`}><LoadingIndicator size={11} /> {t('common.loading')}</span>
                        </div>
                        <div className={sc('tce-candidate-list')}>
                          {Array.from({ length: 4 }, (_, i) => (
                            <div key={i} className={sc('tce-candidate is-skeleton')} aria-hidden="true">
                              <Skeleton variant="circle" height={14} delay={i * 35} />
                              <Skeleton height={11} width={i % 2 === 0 ? '55%' : '40%'} delay={i * 35 + 20} />
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : discoveredModels !== null ? (
                      <div className={sc('tce-candidates')} aria-busy={discovering || undefined}>
                        <div className={sc('tce-candidates-head')}>
                          <span className={sc('tce-candidates-title')}>{t('discover.candidatesTitle')}</span>
                          <span className={sc('tce-candidates-count')}>{pickedModels.size} / {discoveredModels.length}</span>
                          <Button
                            variant="ghost"
                            disabled={visibleDiscovered.length === 0}
                            onClick={toggleAllVisibleDiscovered}
                          >
                            {allVisiblePicked ? t('discover.deselectAll') : t('discover.selectAll')}
                          </Button>
                        </div>
                        <SearchInput
                          value={discoverQuery}
                          onValueChange={setDiscoverQuery}
                          placeholder={t('discover.searchPlaceholder')}
                          aria-label={t('discover.searchAria')}
                        />
                        <div className={sc('tce-candidate-list')}>
                          {visibleDiscovered.length === 0 ? (
                            <p className={sc('tce-candidates-empty')} role="status">{t('discover.noMatch')}</p>
                          ) : visibleDiscovered.map(model => (
                            <label key={model.id} className={sc('tce-candidate')}>
                              <input
                                type="checkbox"
                                checked={pickedModels.has(model.id)}
                                onChange={() => { toggleDiscovered(model.id) }}
                              />
                              <span className={sc('tce-candidate-id')}>{model.id}</span>
                              {model.name && model.name !== model.id ? (
                                <span className={sc('tce-candidate-name')}>{model.name}</span>
                              ) : null}
                            </label>
                          ))}
                        </div>
                        <div className={sc('tce-candidates-actions')}>
                          <Button variant="outline" size="field" onClick={resetDiscovery}>{t('common.cancel')}</Button>
                          <Button
                            variant="primary"
                            size="field"
                            disabled={!canAdoptDiscovered}
                            title={!canAdoptDiscovered ? t('discover.keepOne') : undefined}
                            onClick={adoptDiscoveredModels}
                          >
                            {t('discover.updateList')}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                    <div className={sc('tce-models')}>
                      {models.map((m, idx) => (
                        presetTarget === idx ? (
                          <PresetEditorPanel
                            key={idx}
                            model={m}
                            onChange={(next) => { setModels(prev => prev.map((x, i) => (i === idx ? next : x))) }}
                            onBack={() => { setPresetTarget(null) }}
                          />
                        ) : (
                          <ModelEditor
                            key={idx}
                            model={m}
                            api={api}
                            expanded={expandedModels.has(idx)}
                            onToggle={() => { setModelExpanded(idx, !expandedModels.has(idx)) }}
                            onChange={(next) => { setModels(models.map((x, i) => (i === idx ? next : x))) }}
                            onEditPreset={() => { setPresetTarget(idx); setIconPickerOpen(false) }}
                            onRemove={models.length > 1 ? () => { removeModelAt(idx) } : undefined}
                          />
                        )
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
            <span className="tce-preview-eyebrow">{t('preview.eyebrow')}</span>
            <span className="tce-preview-led">
              <span className={`tce-preview-led-dot ${canSubmit ? 'is-on' : ''}`} />
              <span className="tce-preview-led-label">{canSubmit ? t('preview.ready') : t('preview.standby')}</span>
            </span>
          </div>

          {/* The provider icon lives here, first and large; clicking it swaps
              the left column for the icon chooser. */}
          <button
            type="button"
            className={sc('tce-preview-icon')}
            onClick={() => { setPresetTarget(null); setIconPickerOpen(v => !v) }}
            title={t('icon.choose')}
            aria-label={t('icon.choose')}
            aria-pressed={iconPickerOpen}
          >
            <ProviderIcon
              icon={icon.trim() || undefined}
              iconUrl={iconUrl.trim() || undefined}
              name={displayName.trim() || name.trim() || '?'}
              color={iconColor.trim() || undefined}
              size={56}
            />
          </button>

          <div className="tce-preview-block">
            <span className="tce-preview-label">{t('preview.engineId')}</span>
            {engineId ? (
              <EngineIdValue id={engineId} />
            ) : (
              <span className="tce-preview-id-empty">provider / model-id</span>
            )}
          </div>

          <div className="tce-preview-block">
            <span className="tce-preview-label">{t('preview.name')}</span>
            <span className={sc('tce-preview-brand')}>
              <span className="tce-preview-val" title={displayName.trim() || undefined}>
                {displayName.trim() || <span className="tce-preview-empty">{t('preview.nameEmpty')}</span>}
              </span>
            </span>
          </div>

          <div className="tce-preview-block">
            <span className="tce-preview-label">{t('preview.category')}</span>
            <span className="tce-preview-val" title={category || undefined}>
              {category || <span className="tce-preview-empty">{t('preview.categoryEmpty')}</span>}
            </span>
          </div>

          <div className={`tce-preview-block is-${baseStatus}`}>
            <span className="tce-preview-label">{t('preview.endpoint')}</span>
            <span className="tce-preview-val tce-preview-val-mono" title={baseUrl.trim() || undefined}>
              {baseUrl.trim() || <span className="tce-preview-empty">https://…</span>}
            </span>
          </div>

          <div className="tce-preview-block">
            <span className="tce-preview-label">{t('preview.api')}</span>
            <span className="tce-preview-val tce-preview-val-mono">{api}</span>
          </div>

          {api === 'anthropic' ? (
            <div className="tce-preview-block">
              <span className="tce-preview-label">{t('preview.authField')}</span>
              <span className="tce-preview-val tce-preview-val-mono">{apiKeyField}</span>
            </div>
          ) : null}

          <div className="tce-preview-block">
            <span className="tce-preview-label">{t('preview.kinds')}</span>
            <span
              className="tce-preview-val"
              title={[...new Set(models.filter(m => m.id).map(m => m.kind))].join(' · ') || undefined}
            >
              {[...new Set(models.filter(m => m.id).map(m => m.kind))].join(' · ') || (
                <span className="tce-preview-empty">{t('preview.addModelEmpty')}</span>
              )}
            </span>
          </div>

          <div className="tce-preview-block">
            <span className="tce-preview-label">{t('preview.models')}</span>
            <span className="tce-preview-val">
              {models.filter(m => m.id).length > 0
                ? t('preview.modelCount', { count: models.filter(m => m.id).length })
                : <span className="tce-preview-empty">{t('preview.addModelEmpty')}</span>}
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
        if (m.reasoningEfforts === false) base.reasoningEfforts = false
        else if (Array.isArray(m.reasoningEfforts)) base.reasoningEfforts = entriesToEfforts(m.reasoningEfforts)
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

/** Engine id readout: splits at the provider/model slash so the provider id
 *  ellipsizes and the model id stays intact (middle truncation), and clicking
 *  copies the full id. */
function EngineIdValue({ id }: { id: string }): React.JSX.Element {
  const t = useT(NS)
  const slash = id.lastIndexOf('/')
  const split = slash > 0 && slash < id.length - 1 ? slash : Math.ceil(id.length / 2)
  return (
    <button
      type="button"
      className={sc('tce-preview-id-val')}
      title={t('engineId.copyTitle', { id })}
      aria-label={t('engineId.copyAria', { id })}
      onClick={() => {
        void navigator.clipboard.writeText(id).then(
          () => { bus.emit('ui:toast', { text: t('engineId.copied'), durationMs: 1500 }) },
          () => { bus.emit('ui:toast', { text: t('engineId.copyFailed'), durationMs: 2500 }) },
        )
      }}
    >
      <span className={sc('tce-preview-id-head')}>{id.slice(0, split)}</span>
      <span className={sc('tce-preview-id-tail')}>{id.slice(split)}</span>
      <Icon name="copy" size={10} className={sc('tce-preview-id-copy')} />
    </button>
  )
}

// ── PresetEditorPanel — edits one TTS model's request-body template. It
//    replaces that model's card in the models list (the rest of the form
//    stays visible); the code editor fills the card.
function PresetEditorPanel({
  model,
  onChange,
  onBack,
}: {
  model: ModelRow
  onChange: (m: ModelRow) => void
  onBack: () => void
}): React.JSX.Element {
  const t = useT(NS)
  const preset = inspectPreset(model.preset)
  const invalid = preset.value === null || preset.diagnostic !== null
  const title = model.name.trim() || model.id.trim() || t('preset.newModel')
  return (
    <div className={sc('tce-preset-editor')}>
      <div className={sc('tce-preset-head')}>
        <Button
          variant="ghost"
          iconOnly
          onClick={onBack}
          aria-label={t('preset.back')}
          title={t('preset.back')}
        >
          <Icon name="arrow-left" size={16} />
        </Button>
        <div className={sc('tce-preset-head-text')}>
          <span className={sc('tce-icon-picker-eyebrow')}>{t('form.eyebrowRequestBody')}</span>
          <h3 className={sc('tce-icon-picker-title')}>{t('preset.title', { name: title })}</h3>
        </div>
        <span className={sc(`tce-preset-status${invalid ? ' is-err' : ''}`)}>
          {preset.value === null
            ? t('preset.invalidJson')
            : preset.diagnostic !== null
              ? t('preset.syntaxErrorStatus')
              : preset.fields > 0 ? t('preset.fieldCount', { count: preset.fields }) : t('preset.unset')}
        </span>
      </div>
      <CodeEditor
        fill
        id={`tts-preset-${model.id || 'new'}`}
        language="json"
        value={model.preset}
        onValueChange={(value) => { onChange({ ...model, preset: value }) }}
      />
      {preset.diagnostic !== null ? (
        <p className={sc('tce-preset-error')} role="alert">{presetDiagnosticText(preset.diagnostic, t)}</p>
      ) : null}
      <p className={sc('tce-preset-hint')}>
        {t('preset.hint')}
      </p>
    </div>
  )
}

// ── ModelEditor — one collapsible row per model. The folded summary shows the
//    id and display name; unfolding reveals the kind picker and every model
//    parameter (dsh Models page row shape). The Kind picker drives both the
//    field set AND the input/output modalities written into the provider row.
function ModelEditor({
  model,
  api,
  expanded,
  onToggle,
  onChange,
  onEditPreset,
  onRemove,
}: {
  model: ModelRow
  api: string
  expanded: boolean
  onToggle: () => void
  onChange: (m: ModelRow) => void
  onEditPreset: () => void
  onRemove?: () => void
}): React.JSX.Element {
  const t = useT(NS)
  const isLlmLike: boolean = model.kind === 'chat' || model.kind === 'vision'
  const streamModes: Array<{ value: '' | 'pcm' | 'transcode'; label: string; sub: string }> = [
    { value: '', label: t('stream.off'), sub: t('stream.offSub') },
    { value: 'pcm', label: 'PCM', sub: t('stream.pcmSub') },
    { value: 'transcode', label: t('stream.transcode'), sub: t('stream.transcodeSub') },
  ]
  const preset = inspectPreset(model.preset)
  const presetInvalid = preset.value === null || preset.diagnostic !== null
  const reasoningSetup = reasoningLevelsFor(api)
  const reasoningEntries = Array.isArray(model.reasoningEfforts) ? model.reasoningEfforts : undefined
  const reasoningEnabled = reasoningEntries !== undefined
  const effortError = reasoningError(reasoningEntries, api)
  const usedLevels = new Set(reasoningEntries?.map(entry => entry.level) ?? [])
  const summaryId = model.id.trim()
  const summaryName = model.name.trim()

  const toggleExpanded = (): void => {
    onToggle()
  }
  const setChosenKind = (value: string): void => {
    const k = value as ModelKind
    const km = KIND_BY_VALUE[k]
    onChange({ ...model, kind: k, input: [...km.input], output: [...km.output] })
  }
  const setReasoning = (next: ModelRow['reasoningEfforts']): void => {
    onChange({ ...model, reasoningEfforts: next })
  }
  const toggleReasoning = (on: boolean): void => {
    if (!on) {
      setReasoning(undefined)
      return
    }
    const initial = ['low', 'medium', 'high']
      .filter(level => reasoningSetup.levels.includes(level))
      .map(level => ({ level, value: level }))
    setReasoning(initial)
  }
  const addReasoningLevel = (): void => {
    if (reasoningEntries === undefined) return
    const highest = Math.max(-1, ...reasoningEntries.map(entry => reasoningSetup.levels.indexOf(entry.level)))
    const level = reasoningSetup.levels.find((candidate, index) => index > highest && !usedLevels.has(candidate))
      ?? reasoningSetup.levels.find(candidate => !usedLevels.has(candidate))
    if (level === undefined) return
    setReasoning([...reasoningEntries, { level, value: level === 'off' ? '' : level }])
  }
  const changeReasoningLevel = (index: number, entry: EffortEntry, nextLevel: string): void => {
    if (reasoningEntries === undefined) return
    const carried = !reasoningSetup.levelsOnly
      && entry.level !== 'off' && nextLevel !== 'off'
      && entry.value.trim().length > 0 && entry.value.trim() !== entry.level
    const value = carried ? entry.value : nextLevel === 'off' ? '' : nextLevel
    setReasoning(reasoningEntries.map((item, at) => (at === index ? { level: nextLevel, value } : item)))
  }
  const editReasoningValue = (index: number, value: string): void => {
    if (reasoningEntries === undefined) return
    setReasoning(reasoningEntries.map((item, at) => (at === index ? { ...item, value } : item)))
  }
  const removeReasoningLevel = (index: number): void => {
    if (reasoningEntries === undefined) return
    setReasoning(reasoningEntries.filter((_, at) => at !== index))
  }
  const choicesFor = (level: string): string[] => [
    ...(reasoningSetup.levels.includes(level) ? [] : [level]),
    ...reasoningSetup.levels.filter(choice => choice === level || !usedLevels.has(choice)),
  ]

  return (
    <div className={sc(`tce-model is-${model.kind}${expanded ? ' is-expanded' : ''}`)}>
      <div className={sc('tce-model-head')}>
        <Button
          variant="ghost"
          iconOnly
          onClick={toggleExpanded}
          aria-expanded={expanded}
          aria-label={expanded ? t('model.collapseAria') : t('model.expandAria')}
          title={expanded ? t('card.collapse') : t('model.expandTitle')}
        >
          <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} />
        </Button>
        {expanded ? (
          <Dropdown
            block
            variant="field"
            value={model.kind}
            onValueChange={setChosenKind}
            items={kindOptions(t)}
          />
        ) : (
          <button type="button" className={sc('tce-model-summary')} onClick={toggleExpanded}>
            <span className={sc(`tce-model-summary-id${summaryId ? '' : ' is-empty'}`)}>
              {summaryId || t('model.unnamed')}
            </span>
            {summaryName ? <span className={sc('tce-model-summary-name')}>{summaryName}</span> : null}
            <span className={sc('tce-model-kind-chip')}>{kindLabel(t, model.kind)}</span>
          </button>
        )}
        <span className={sc('tce-model-head-spacer')} />
        {onRemove ? (
          <Button
            variant="ghost"
            iconOnly
            className="list-del"
            onClick={onRemove}
            title={t('model.remove')}
            aria-label={t('model.remove')}
          >
            <Icon name="trash" size={14} />
          </Button>
        ) : null}
      </div>
      {expanded ? (
        <>
          <div className="tce-model-row">
            <Field label={t('model.fieldId')}>
              <TextInput
                value={model.id}
                placeholder={model.kind === 'tts' ? 'tts-model' : 'claude-sonnet-4-6'}
                onValueChange={(v) => { onChange({ ...model, id: v }) }}
                className="is-mono"
              />
            </Field>
            <Field label={t('form.displayName')}>
              <TextInput
                value={model.name}
                placeholder={model.kind === 'tts' ? 'TTS Model' : 'Claude Sonnet 4.6'}
                onValueChange={(v) => { onChange({ ...model, name: v }) }}
              />
            </Field>
          </div>
          <div className="tce-model-row">
            <Field label={t('model.fieldInput')}>
              <Dropdown
                items={MODALITY_ITEMS}
                multi
                block
                variant="field"
                values={model.input}
                onValuesChange={(next) => { onChange({ ...model, input: next as Modality[] }) }}
                placeholder={t('model.inputPlaceholder')}
              />
            </Field>
            <Field label={t('model.fieldOutput')}>
              <Dropdown
                items={MODALITY_ITEMS}
                multi
                block
                variant="field"
                values={model.output}
                onValuesChange={(next) => { onChange({ ...model, output: next as Modality[] }) }}
                placeholder={t('model.outputPlaceholder')}
              />
            </Field>
          </div>
          {isLlmLike ? (
            <>
              <div className="tce-model-row">
                <Field label={t('model.fieldContext')}>
                  <TextInput
                    value={model.contextWindow}
                    placeholder="200000"
                    onValueChange={(v) => { onChange({ ...model, contextWindow: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label={t('model.fieldMaxOut')}>
                  <TextInput
                    value={model.maxTokens}
                    placeholder="8192"
                    onValueChange={(v) => { onChange({ ...model, maxTokens: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label={t('model.fieldCostIn')}>
                  <TextInput
                    value={model.costInput}
                    placeholder="3"
                    onValueChange={(v) => { onChange({ ...model, costInput: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label={t('model.fieldCostOut')}>
                  <TextInput
                    value={model.costOutput}
                    placeholder="15"
                    onValueChange={(v) => { onChange({ ...model, costOutput: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
              <div className="tce-model-row">
                <Field label={t('model.fieldCacheRead')}>
                  <TextInput
                    value={model.costCacheRead}
                    placeholder="0.3"
                    onValueChange={(v) => { onChange({ ...model, costCacheRead: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label={t('model.fieldCacheWrite')}>
                  <TextInput
                    value={model.costCacheWrite}
                    placeholder="3.75"
                    onValueChange={(v) => { onChange({ ...model, costCacheWrite: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
              <div className={sc('tce-reasoning')}>
                <div className={sc('tce-reasoning-head')}>
                  <div className={sc('tce-reasoning-title')}>
                    <span className={sc('tce-reasoning-label')}>{t('reasoning.title')}</span>
                  </div>
                  <Toggle
                    checked={reasoningEnabled}
                    onCheckedChange={toggleReasoning}
                    label={reasoningEnabled ? t('reasoning.enabled') : t('reasoning.off')}
                  />
                </div>
                {reasoningEntries !== undefined ? (
                  <>
                    <p className={sc('tce-reasoning-hint')}>
                      {t('reasoning.hint')}
                    </p>
                    {reasoningEntries.length > 0 ? (
                      <div className={sc('tce-reasoning-labels')} aria-hidden="true">
                        <span>{t('reasoning.levelCol')}</span>
                        <span>{t('reasoning.valueCol')}</span>
                        <span />
                      </div>
                    ) : null}
                    {reasoningEntries.map((entry, index) => (
                      <div key={index} className={sc('tce-reasoning-row')}>
                        <Dropdown
                          block
                          variant="field"
                          value={entry.level}
                          items={choicesFor(entry.level).map(choice => ({ value: choice, label: choice }))}
                          onValueChange={(next) => { changeReasoningLevel(index, entry, next) }}
                        />
                        <TextInput
                          value={entry.value}
                          placeholder={entry.level === 'off' ? t('reasoning.offPlaceholder') : entry.level}
                          onValueChange={(next) => { editReasoningValue(index, next) }}
                          disabled={entry.level === 'off' || reasoningSetup.levelsOnly}
                          className="is-mono"
                        />
                        <Button
                          variant="ghost"
                          iconOnly
                          className={sc('tce-reasoning-remove')}
                          onClick={() => { removeReasoningLevel(index) }}
                          title={t('reasoning.removeTitle')}
                          aria-label={t('reasoning.removeAria', { level: entry.level })}
                        >
                          <Icon name="close" size={12} />
                        </Button>
                      </div>
                    ))}
                    {effortError ? <p className={sc('tce-reasoning-error')}>{effortError}</p> : null}
                    <div className={sc('tce-reasoning-actions')}>
                      <Button
                        variant="outline"
                        size="field"
                        disabled={reasoningSetup.levels.every(level => usedLevels.has(level))}
                        onClick={addReasoningLevel}
                      >
                        <Icon name="plus" size={12} /> {t('reasoning.addLevel')}
                      </Button>
                    </div>
                  </>
                ) : null}
              </div>
            </>
          ) : (
            <>
              <div className={sc('tce-model-row tce-model-row-full')}>
                <Field label={t('model.fieldUrl')} hint={t('model.urlHint')}>
                  <TextInput
                    value={model.url}
                    placeholder="https://api.example.com/v1/tts"
                    onValueChange={(v) => { onChange({ ...model, url: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
              {model.kind === 'tts' && (
                <>
                  {/* The card's own grid: two columns a row, block controls —
                        the same shape the modality rows above use. */}
                  <div className="tce-model-row">
                    <Field label={t('model.stream')}>
                      <Dropdown
                        block
                        variant="field"
                        value={model.stream}
                        items={streamModes}
                        onValueChange={(v) => { onChange({ ...model, stream: v }) }}
                      />
                    </Field>
                    <Field label={t('model.sampleRate')}>
                      <TextInput
                        value={model.rate}
                        placeholder="24000"
                        onValueChange={(v) => { onChange({ ...model, rate: v }) }}
                        className="is-mono"
                      />
                    </Field>
                  </div>
                  <div className="tce-model-row">
                    <Field label={t('model.channels')}>
                      <TextInput
                        value={model.channels}
                        placeholder="1"
                        onValueChange={(v) => { onChange({ ...model, channels: v }) }}
                        className="is-mono"
                      />
                    </Field>
                  </div>
                  {/* The template is a document: its way in spans the row. */}
                  <div className={sc('tce-model-row tce-model-row-full')}>
                    <Field label={t('model.preset')}>
                      <Button
                        variant={presetInvalid ? 'danger' : 'outline'}
                        size="field"
                        onClick={onEditPreset}
                      >
                        {presetInvalid ? t('model.presetFix') : t('model.presetEdit')}
                      </Button>
                    </Field>
                  </div>
                </>
              )}
              <div className="tce-model-row">
                <Field
                  label={t('model.fieldCostInUnit')}
                  hint={
                    model.kind === 'image'
                      ? t('model.costHintImage')
                      : model.kind === 'video'
                        ? t('model.costHintVideo')
                        : model.kind === 'audio'
                          ? t('model.costHintAudio')
                          : model.kind === 'embedding'
                            ? t('model.costHintEmbedding')
                            : t('model.costHintCall')
                  }
                >
                  <TextInput
                    value={model.costInput}
                    placeholder="0.04"
                    onValueChange={(v) => { onChange({ ...model, costInput: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field
                  label={t('model.fieldCostOutUnit')}
                  hint={
                    model.kind === 'image'
                      ? t('model.costHintImage')
                      : model.kind === 'video'
                        ? t('model.costHintVideo')
                        : model.kind === 'audio'
                          ? t('model.costHintAudio')
                          : model.kind === 'embedding'
                            ? t('model.costHintEmbedding')
                            : t('model.costHintCall')
                  }
                >
                  <TextInput
                    value={model.costOutput}
                    placeholder="0.04"
                    onValueChange={(v) => { onChange({ ...model, costOutput: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
            </>
          )}
        </>
      ) : null}
    </div>
  )
}
