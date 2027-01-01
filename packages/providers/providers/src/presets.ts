/** Provider preset shapes, shared by the provider source seam and the add
 *  dialog. The data itself is not bundled here: registered provider sources
 *  (the built-in `@lucky/cc-switch` plugin) extract presets and model lists
 *  from the locally installed app and serve them through the provider RPC. */
import type { Provider } from '@lucky/settings'

export interface ProviderPreset {
  /** Slug; doubles as the `config.models.providers` key and the provider half
   *  of a `"<id>/<modelId>"` model id. */
  id: string
  /** Display name for the picker row. */
  name: string
  /** Default inference base URL. */
  baseUrl: string
  /** API protocol — cc-switch `ClaudeApiFormat` vocabulary (`openai_chat` also
   *  covers OpenAI-compatible + ollama-style endpoints, `anthropic` is the
   *  native Messages wire format). */
  api: Provider['api']
  /** Preferred env var holding the key, if any. */
  keyEnvVar?: string
  /** False for local servers that need no key (ollama). */
  authRequired: boolean
  /** "Get a key at …" hint shown beside the picker / key prompt. */
  docUrl?: string
  /** Provider homepage — the card's external link. */
  websiteUrl?: string
  /** Brand icon slug resolved by the provider source's own icon hook. */
  icon?: string
  /** Icon tint (hex) for monochrome icons. */
  iconColor?: string
  /** Provider category badge (official | cn_official | aggregator | third_party | custom). */
  category?: string
  /** Which Anthropic header the key authenticates. */
  apiKeyField?: string
}

/** One row of `providers.providerPresets`: the picker fields the provider
 *  form needs plus the extracted model list. */
export interface ProviderPresetItem extends Pick<
  ProviderPreset,
  'id' | 'name' | 'baseUrl' | 'api' | 'icon' | 'iconColor' | 'category' | 'websiteUrl' | 'apiKeyField'
> {
  models: readonly string[]
  /** Backend URL of the preset's icon when the source serves one. */
  iconUrl?: string
  /** Which preset source produced the row. */
  source?: 'cc-switch' | 'builtin'
}

/** The store's wire-protocol vocabulary, in the add-provider form's order. */
export const WIRE_APIS = ['anthropic', 'openai_chat', 'openai_responses', 'gemini_native'] as const

/** One select option a provider source extracts from the app it mirrors. */
export interface ProviderFormOption {
  value: string
  label: string
}

/** Add-provider form vocabulary extracted from a provider source: wire
 *  formats, vendor categories and Anthropic auth slots with the source's own
 *  display labels. */
export interface ProviderFormConfig {
  apiFormats: ProviderFormOption[]
  categories: ProviderFormOption[]
  authFields: ProviderFormOption[]
}

/** Other wire-protocol spellings a source may declare (pi-ai protocol ids,
 *  legacy names) → the `ClaudeApiFormat` vocabulary the store speaks. Applied
 *  at the merged-view choke point so every consumer sees one vocabulary. */
export const API_ALIASES: Record<string, string> = {
  'anthropic-messages': 'anthropic',
  'google-generative-ai': 'gemini_native',
  openai: 'openai_chat',
  'openai-completions': 'openai_chat',
  'openai-responses': 'openai_responses',
  ollama: 'openai_chat',
}

/** The wire protocol a provider source declared, in the cc-switch
 *  `ClaudeApiFormat` vocabulary; undefined when it declared none this vocabulary knows. */
export function wireApi(declared: string | undefined): Provider['api'] | undefined {
  if (!declared) return undefined
  const value = declared.trim().toLowerCase()
  if ((WIRE_APIS as readonly string[]).includes(value)) return value
  return API_ALIASES[value]
}
