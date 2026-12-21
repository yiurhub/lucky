/** Store provider → the dsh section's pi-ai profile, as pure data.
 *
 *  The projection is one-way (the read side lives in `index.ts`, where the
 *  settings and credential seams are) and holds no state, so what lucky writes
 *  into `llm-pi-ai` can be read — and pinned — without a booted host.
 *
 *  A model row travels whole, the way the stock Models page writes its own
 *  (`{...model}`): only the fields pi-ai spells differently are projected
 *  (`input` down to the modalities it accepts), and fields the section's schema
 *  keeps but pi-ai never reads (`output`, `cost`, `url`) ride along.
 *  `reasoningEfforts` is lucky-owned through the console's model editor;
 *  fields an existing row carries that lucky does not own (`compat`, …) survive
 *  an edit instead of being rebuilt.
 *
 *  The rows the chat projection cannot carry (non-chat models, and a provider
 *  whose models are all non-chat) plus lucky's presentation facts travel
 *  in the adapter row's own settings (`extras` in `index.ts`) — never in a
 *  lucky file.
 */
import { supportedProtocols } from '@deepseek-ai/dsh-llm-pi-ai'
import { deriveKeyRef } from '@lucky/providers/key-ref.js'
import type { Model, Provider } from '@lucky/settings'

export { deriveKeyRef }

/** Lucky wire-protocol vocabulary → pi-ai protocol identifiers (dsh adapter
 *  owned; other agent adapters map their own protocol names). */
export const PI_AI_PROTOCOL: Record<string, string> = {
  openai_chat: 'openai-completions',
  openai_responses: 'openai-responses',
  anthropic: 'anthropic-messages',
  gemini_native: 'google-generative-ai',
}

/** pi-ai protocol id → lucky wire protocol, for adopting page-created routes. */
export const LUCKY_API: Record<string, string> = {
  'openai-completions': 'openai_chat',
  'openai-responses': 'openai_responses',
  'anthropic-messages': 'anthropic',
  'google-generative-ai': 'gemini_native',
}

/** The pi-ai protocol id a lucky provider's `api` names, or undefined when the
 *  adapter cannot serve it (`supportedProtocols` is dsh's own table). */
export function piAiApi(api: string): string | undefined {
  const mapped = PI_AI_PROTOCOL[api] ?? api
  return supportedProtocols().includes(mapped) ? mapped : undefined
}

/** One pi-ai profile model row (a structural subset of the section's schema). */
export interface PiAiModelRow {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  input: ('text' | 'image')[]
  /** pi-ai `reasoningEfforts`: the offered thinking levels and their wire
   *  spellings, `false` pinning a non-reasoning model. */
  reasoningEfforts?: false | Record<string, string | null>
  /** Lucky's own model facts, under lucky's own spellings. pi-ai declares
   *  none of them and never reads them, but the section schema keeps keys it
   *  does not declare, so the row can carry them to disk and the read side
   *  reads them back. */
  output?: Model['output']
  cost?: Model['cost']
  url?: Model['url']
  /** Fields another surface (the dsh Models page, a hand-edited patch) wrote;
   *  they survive an edit that does not own them. */
  [key: string]: unknown
}

/** One pi-ai provider profile (what the section stores per route key). */
export interface PiAiProfile {
  apiKeyEnv?: string
  api?: string
  baseURL?: string
  displayName?: string
  models?: PiAiModelRow[]
  [key: string]: unknown
}

/** pi-ai accepts `text`/`image` only. */
export function modalityOf(model: { input?: readonly string[] }): ('text' | 'image')[] {
  return (model.input ?? []).includes('image') ? ['text', 'image'] : ['text']
}

/** Chat-capable store models → pi-ai rows. */
export function chatRows(provider: Provider): PiAiModelRow[] {
  const out: PiAiModelRow[] = []
  for (const m of provider.models) {
    if (!m.input.includes('text')) continue
    if ((m.output ?? ['text'])[0] !== 'text') continue
    const row: PiAiModelRow = { id: m.id, input: modalityOf(m) }
    if (m.name) row.name = m.name
    if (typeof m.contextWindow === 'number') row.contextWindow = m.contextWindow
    if (typeof m.maxTokens === 'number') row.maxTokens = m.maxTokens
    if (m.output) row.output = m.output
    if (m.cost) row.cost = m.cost
    if (m.url) row.url = m.url
    if (m.reasoningEfforts !== undefined) row.reasoningEfforts = m.reasoningEfforts
    out.push(row)
  }
  return out
}

/** Fields this module owns on a model row; everything else on an existing row
 *  is preserved across an edit. */
const OWNED_MODEL_FIELDS = ['id', 'name', 'contextWindow', 'maxTokens', 'input', 'output', 'cost', 'url', 'reasoningEfforts'] as const

/** Merge one projected row over the profile's existing row of the same id,
 *  keeping fields lucky does not own (`reasoningEfforts`, `compat`, …). */
function mergeModelRow(row: PiAiModelRow, existing: PiAiModelRow | undefined): PiAiModelRow {
  if (existing === undefined) return row
  const kept: Record<string, unknown> = { ...existing }
  for (const field of OWNED_MODEL_FIELDS) Reflect.deleteProperty(kept, field)
  return { ...kept, ...row }
}

/** The pi-ai profile for one provider, or undefined when the section cannot
 *  serve it (no chat models). Throws when the provider names a protocol this
 *  dsh build cannot serve, so the write fails loud instead of vanishing. */
export function desiredProfile(
  key: string,
  provider: Provider,
  existing?: PiAiProfile,
): PiAiProfile | undefined {
  const rows = chatRows(provider)
  if (rows.length === 0) return undefined
  const api = piAiApi(provider.api)
  if (api === undefined) {
    throw new Error(
      `provider "${key}" names api "${provider.api}", which dsh-llm-pi-ai cannot serve;`
      + ` supported protocols are ${supportedProtocols().join(', ')}`,
    )
  }
  const existingModels = new Map((existing?.models ?? []).map(row => [row.id, row]))
  // Keep fields another surface owns (retryPolicy, compat, …); overwrite only
  // what this console edits.
  const profile: PiAiProfile = { ...existing }
  const keyEnv = existing?.apiKeyEnv ?? (provider.apiKey ? deriveKeyRef(key) : undefined)
  if (keyEnv !== undefined) profile.apiKeyEnv = keyEnv
  else Reflect.deleteProperty(profile, 'apiKeyEnv')
  profile.api = api
  if (provider.baseUrl) profile.baseURL = provider.baseUrl
  else Reflect.deleteProperty(profile, 'baseURL')
  if (provider.displayName && provider.displayName !== key) profile.displayName = provider.displayName
  else Reflect.deleteProperty(profile, 'displayName')
  profile.models = rows.map(row => mergeModelRow(row, existingModels.get(row.id)))
  return profile
}

/** Store models the chat projection does not carry (non-chat kinds). */
export function nonChatRows(provider: Provider): Model[] {
  const chat = new Set(chatRows(provider).map(r => r.id))
  return provider.models.filter(m => !chat.has(m.id))
}

/** The lucky-only record persisted beside a provider's dsh profile: provider
 *  facts the pi-ai profile does not carry (art, category, field flags, meta)
 *  and the non-chat model rows. The credential stays in the credential store. */
export function extraOf(provider: Provider): Provider {
  return { ...provider, apiKey: '', models: nonChatRows(provider) }
}

/** Whether an extra record only carries meta for a route that has no profile
 *  of its own (a shipped route's usage query). */
export function isMetaOnlyExtra(extra: Provider): boolean {
  return extra.models.length === 0 && !extra.baseUrl && !extra.api && !extra.displayName
}

