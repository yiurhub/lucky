/** Provider preset shapes, shared by the provider source seam and the add
 *  dialog. The data itself is not bundled here: registered provider sources
 *  (the built-in `@lucky/cc-switch` plugin) extract presets and model lists
 *  from the locally installed app and serve them through `/api/v1/providers`. */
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

/** One row of GET /api/v1/providers/presets: the picker fields the provider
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
