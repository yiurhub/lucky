/** Store provider → the dsh section's pi-ai profile, as pure data.
 *
 *  The projection is one-way (the adopt side reads a section row back in
 *  `index.ts`, where the credential and settings seams live) and holds no
 *  state, so what lucky writes into `llm-pi-ai` can be read — and pinned —
 *  without a booted host.
 *
 *  A model row travels whole, the way the stock Models page writes its own
 *  (`{...model}`): only the fields pi-ai spells differently are projected
 *  (`input` down to the modalities it accepts, `effort` onto
 *  `reasoningEfforts`). The section's schema keeps the keys it does not
 *  declare, so lucky's own model facts (`output`, `cost`, `url`) ride along
 *  instead of living only in memory.
 */
import type { Model, Provider } from '@lucky/settings'

/** dsh default-value parity — llm-deepseek `DEFAULT_CONTEXT_WINDOW` /
 *  `DEFAULT_MAX_TOKENS`: what a chat model without an explicit capacity
 *  resolves to (1M context / 256k output cap). One value set for every
 *  consumer; no caller invents its own fallback. */
export const DEFAULT_CONTEXT_WINDOW = 1_000_000
export const DEFAULT_MAX_TOKENS = 256_000

/** Lucky wire protocol (cc-switch vocabulary) → pi-ai protocol id. */
export const PI_AI_API: Record<string, string> = {
  openai_chat: 'openai-completions',
  openai_responses: 'openai-responses',
  anthropic: 'anthropic-messages',
}

/** ui-settings-models `deriveKeyRef` verbatim — the conventional credential
 *  reference a Models-page row resolves its key through. */
export function deriveKeyRef(provider: string): string {
  return `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
}

/** One pi-ai profile model row (a structural subset of the section's schema). */
export interface PiAiModelRow {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  input: string[]
  /** pi-ai `reasoningEfforts`: the offered thinking levels and their wire
   *  spellings, `false` pinning a non-reasoning model. */
  reasoningEfforts?: false | Record<string, string | null>
  /** Lucky's own model facts, under lucky's own spellings. pi-ai declares
   *  none of them and never reads them, but the section schema keeps keys it
   *  does not declare, so the row can carry them to disk and the adopt reads
   *  them back. */
  output?: Model['output']
  cost?: Model['cost']
  url?: Model['url']
}

/** One pi-ai provider profile (what the section stores per route key). */
export interface PiAiProfile {
  apiKeyEnv?: string
  api?: string
  baseURL?: string
  displayName?: string
  models?: PiAiModelRow[]
}

/** The offered thinking levels and their wire spellings, declared only where
 *  the bridged protocol's effort parameter is a protocol-level vocabulary
 *  these spellings are drawn from. `off` carries no wire value — pi-ai reads
 *  the absent entry as "supported, send nothing". */
const EFFORT_LEVELS: Record<string, string | null> = { off: null, low: 'low', medium: 'medium', high: 'high' }

/** Loopback endpoint — the local OpenAI-compatible server class (ollama /
 *  LM Studio defaults). pi-ai's dispatch recognizes no gateway family for
 *  these, so the effort value is per-model server truth (a boolean think for
 *  qwen3-class models, an effort enum only for gpt-oss-class ones) and no
 *  dict can be attested. */
function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    return host === 'localhost' || host === '::1' || /^127(?:\.\d+){3}$/.test(host)
  } catch {
    return false
  }
}

/** The declaration one chat model row projects: the shared dict where the
 *  protocol's effort vocabulary is protocol-level (Responses
 *  `reasoning.effort` and Anthropic adaptive `effort` both enumerate
 *  low/medium/high, and Anthropic's non-adaptive path sends a token budget
 *  instead of the string); nothing on a local openai-completions endpoint —
 *  omitting inherits the installed catalog's capability when pi-ai ships one
 *  (it ships none for these gateways), the contract's "no claim"; `false` on
 *  the schema opt-out. */
function effortDeclaration(api: string | undefined, baseUrl: string, m: Model): PiAiModelRow['reasoningEfforts'] {
  if (m.effort === false) return false
  if (api === 'openai-completions' && isLocalEndpoint(baseUrl)) return undefined
  return EFFORT_LEVELS
}

/** pi-ai accepts `text`/`image` only. */
export function modalityOf(model: { input?: readonly string[] }): ('text' | 'image')[] {
  return (model.input ?? []).includes('image') ? ['text', 'image'] : ['text']
}

/** Chat-capable store models → pi-ai rows. */
export function chatRows(provider: Provider): PiAiModelRow[] {
  const api = PI_AI_API[provider.api]
  const out: PiAiModelRow[] = []
  for (const m of provider.models) {
    if (!m.input.includes('text')) continue
    if ((m.output ?? ['text'])[0] !== 'text') continue
    const row: PiAiModelRow = { id: m.id, input: modalityOf(m) }
    if (m.name) row.name = m.name
    if (typeof m.contextWindow === 'number') row.contextWindow = m.contextWindow
    // dsh reads a declared `maxTokens` as this model's per-request default and
    // sends it on every call; a value it inherits from its own catalog, or the
    // route's `defaultMaxTokens`, stays a capability and is never sent. The
    // number lucky fills for a model that names none is neither the model's
    // real cap nor a choice someone made, so it is left to dsh: declaring it
    // asks the endpoint for an output budget it may refuse (zhipu's coding
    // endpoint caps at 131072 against the 256k fill).
    if (typeof m.maxTokens === 'number' && m.maxTokens !== DEFAULT_MAX_TOKENS) row.maxTokens = m.maxTokens
    if (m.output) row.output = m.output
    if (m.cost) row.cost = m.cost
    if (m.url) row.url = m.url
    const efforts = effortDeclaration(api, provider.baseUrl, m)
    if (efforts !== undefined) row.reasoningEfforts = efforts
    out.push(row)
  }
  return out
}

/** The pi-ai profile for one provider, or undefined when the section cannot
 *  serve it (no chat models, or a protocol this build has no id for). */
export function desiredProfile(key: string, provider: Provider): PiAiProfile | undefined {
  const rows = chatRows(provider)
  if (rows.length === 0) return undefined
  const api = PI_AI_API[provider.api]
  if (!api) return undefined
  return {
    api,
    ...(provider.apiKey ? { apiKeyEnv: deriveKeyRef(key) } : {}),
    ...(provider.baseUrl ? { baseURL: provider.baseUrl } : {}),
    ...(provider.displayName && provider.displayName !== key ? { displayName: provider.displayName } : {}),
    models: rows,
  }
}
