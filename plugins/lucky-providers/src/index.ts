/**
 * dsh adapter for the engine-neutral provider seam (`ctx.providers`).
 *
 * dsh owns the durable provider facts: the web profile's
 * `@deepseek-ai/dsh-llm-pi-ai` row stores one profile per route in its
 * settings section, the credential store holds the keys, and the llm registry
 * registers the adapter-shipped routes. This plugin publishes that state as
 * `AgentProvidersService` and writes edits back through the same seams —
 * credential first, then the section — so lucky's console reads and writes one
 * shape instead of dsh internals. It owns no store of its own.
 *
 * The rows pi-ai's profile cannot carry (non-chat models) and lucky's
 * presentation facts live in this row's own volatile settings field
 * (`extras`), persisted by dsh's settings service like any other plugin
 * configuration.
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {
  AgentContext,
  AgentDiscoveredModel,
  AgentProviderDiscoveryRequest,
  AgentProviderModel,
  AgentProviderRow,
  AgentProvidersService,
  AgentProviderUsageRequest,
  AgentProviderUsageResult,
} from '@lucky/agent-contract'
import {
  accountClientMetadata,
  mapAccountBalance,
  routeFactsFromAuth,
  type DeepSeekAccount,
  type DeepSeekAuth,
} from './account-usage.js'
import { setStoredCredential } from '@lucky/dsh-core/credentials.js'
import type { Model, Provider } from '@lucky/settings'
import { errorMessage } from '@lucky/util-core/errors.js'
import {
  deriveKeyRef,
  desiredProfile,
  extraOf,
  isMetaOnlyExtra,
  LUCKY_API,
  modalityOf,
  PI_AI_PROTOCOL,
  type PiAiModelRow,
  type PiAiProfile,
} from './section-profile.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-providers'

/** Waits for the llm registry, the config services and the profile row lookup. */
export const inject = ['llm', 'settings', 'credentials', 'configEditor'] as const

/** Lucky-only provider facts persisted in this row's own profile settings. */
export interface Config {
  extras: Volatile<Record<string, Provider>>
}

/** Plugin configuration schema — `extras` holds the lucky-only provider records. */
export const Config = z.object({
  extras: z.dict(z.any()).default({}).volatile(),
})

export interface ResolvedConfig {
  extras: Volatile<Record<string, Provider>>
}

/** Presentation the contract has no slot for. The console's merged
 *  view reads them structurally; the curated table supplies what a route's
 *  brand facts look like (dsh carries none). */
export interface DshProviderRow extends AgentProviderRow {
  icon?: string
  iconColor?: string
  category?: string
  apiKeyField?: string
  providerType?: string
  websiteUrl?: string
  meta?: Provider['meta']
}

type SectionOp = { op: 'set'; path: string[]; value: unknown } | { op: 'unset'; path: string[] }

interface SettingsDescriptor {
  ns: string
  value?: unknown
  user?: unknown
}

interface DshSettings {
  describe(options?: { redactSecrets?: boolean }): SettingsDescriptor[]
  mutate(ns: string, ops: SectionOp[]): Promise<void>
}

interface DshConfigEditor {
  configuration(): Array<{ entry: { options: { id: string; name: string } } }>
}

interface DshCredentials {
  resolve(ref: unknown): Promise<{ value?: string } | undefined>
  describe?(ref: unknown): Promise<{ configured: boolean; writable?: boolean }>
  unset?(ref: unknown): Promise<void>
}

interface DshRouteInfo {
  id: string
  name: string
}

interface DshDirectoryEntry {
  provider: string
  displayName: string
  settingsNs: string
  settingsPath?: readonly string[]
  defaultBaseURL?: string
}

interface DshLlm {
  listProviders(): DshRouteInfo[]
  listConfigurableProviders(): DshDirectoryEntry[]
  listModels(provider: string): Promise<Array<{ id: string; name?: string; inputModalities?: string[] }>>
  discoverModels?(
    settingsNs: string,
    request: { provider?: string; baseURL?: string; api?: string; apiKey?: string },
    signal?: AbortSignal,
  ): Promise<Array<{
    id: string
    name?: string
    contextWindow?: number
    maxTokens?: number
    inputModalities?: readonly string[]
  }>>
}

/** dsh's fixed settings namespace for provider profiles — a plugin constant,
 *  independent of the profile row's id. */
const PROVIDER_NS = 'llm-pi-ai'

/** Walk a settings namespace value along a directory entry's settingsPath. */
function atPath(root: unknown, path: readonly string[]): unknown {
  let node = root
  for (const segment of path) {
    if (node === null || typeof node !== 'object') return undefined
    node = (node as Record<string, unknown>)[segment]
  }
  return node
}

/** One section profile as the contract's model row. */
function modelFromPiAi(row: PiAiModelRow): AgentProviderModel {
  const model: AgentProviderModel = { id: row.id, name: row.name ?? row.id, input: modalityOf(row) }
  if (typeof row.contextWindow === 'number') model.contextWindow = row.contextWindow
  if (typeof row.maxTokens === 'number') model.maxTokens = row.maxTokens
  if (Array.isArray(row.output)) model.output = row.output
  if (row.cost) model.cost = row.cost
  if (typeof row.url === 'string') model.url = row.url
  // Round-trip the effort declaration: a declared dict (or `false`) maps back
  // onto the model row's reasoningEfforts; `effort` stays a derived flag.
  if (row.reasoningEfforts !== undefined) {
    model.reasoningEfforts = row.reasoningEfforts
    model.effort = row.reasoningEfforts !== false
  }
  return model
}

/** One lucky record (non-chat model row) as the contract's model row. */
function modelFromLucky(m: Model): AgentProviderModel {
  const model: AgentProviderModel = { id: m.id, name: m.name, input: m.input }
  if (m.output) model.output = m.output
  if (typeof m.contextWindow === 'number') model.contextWindow = m.contextWindow
  if (typeof m.maxTokens === 'number') model.maxTokens = m.maxTokens
  if (m.cost) model.cost = m.cost
  if (typeof m.url === 'string') model.url = m.url
  if (m.reasoningEfforts !== undefined) {
    model.reasoningEfforts = m.reasoningEfforts
    model.effort = m.reasoningEfforts !== false
  }
  return model
}

/** Overlay the lucky-only record's presentation facts onto a row. */
function withExtra(row: DshProviderRow, extra: Provider | undefined): DshProviderRow {
  if (extra === undefined) return row
  if (extra.icon) row.icon = extra.icon
  if (extra.iconColor) row.iconColor = extra.iconColor
  if (extra.category) row.category = extra.category
  if (extra.apiKeyField) row.apiKeyField = extra.apiKeyField
  if (extra.providerType) row.providerType = extra.providerType
  if (extra.websiteUrl) row.websiteUrl = extra.websiteUrl
  if (extra.meta) row.meta = extra.meta
  return row
}

class DshProviders extends Service implements AgentProvidersService {
  /** Projected settings view, cached until any settings document changes.
   *  describe() rebuilds every plugin's form schema; a read-heavy list() call
   *  used to pay for it twice per request. */
  private describedView: SettingsDescriptor[] | undefined
  /** Meta writes awaiting one coalesced settings mutate (the reconcile is slow). */
  private readonly pendingMeta = new Map<string, Record<string, unknown> | undefined>()
  private metaTimer: ReturnType<typeof setTimeout> | undefined
  private metaFlushing: Promise<void> = Promise.resolve()

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'providers')
    ctx.on('settings/document-updated', () => { this.describedView = undefined })
    ctx.effect(() => () => {
      if (this.metaTimer !== undefined) {
        clearTimeout(this.metaTimer)
        this.metaTimer = undefined
      }
    }, 'lucky-providers.meta-timer')
  }

  private described(): SettingsDescriptor[] {
    return (this.describedView ??= this.settings().describe())
  }

  private settings(): DshSettings {
    return this.ctx.get('settings') as DshSettings
  }

  private credentials(): DshCredentials {
    return this.ctx.get('credentials') as DshCredentials
  }

  private llm(): DshLlm {
    return this.ctx.get('llm') as DshLlm
  }

  private deepseekAuth(): DeepSeekAuth | undefined {
    return this.ctx.get('deepseekAuth') as DeepSeekAuth | undefined
  }

  private deepseekAccount(): DeepSeekAccount | undefined {
    return this.ctx.get('deepseekAccount') as DeepSeekAccount | undefined
  }

  /** Endpoint origin and API-key reference of a dsh-shipped DeepSeek route,
   *  read through dsh's own auth service so no default URL is duplicated. */
  private routeFacts(id: string): { baseUrl?: string; reference?: string } {
    return routeFactsFromAuth(this.deepseekAuth(), id)
  }

  /** The pi-ai adapter's fixed settings namespace. dsh-llm-pi-ai registers
   *  this constant itself; a profile row id may differ and is not the key. */
  private namespace(): string {
    return PROVIDER_NS
  }

  /** Lucky-only provider records, keyed by provider id, with pending meta
   *  flips overlaid so reads see a just-saved usage query immediately. */
  private extras(): Record<string, Provider | undefined> {
    const stored = this.config.extras.get() as unknown as Record<string, Provider | undefined>
    if (this.pendingMeta.size === 0) return stored
    const out = { ...stored }
    for (const [id, meta] of this.pendingMeta) {
      const extra = out[id]
      if (meta === undefined) {
        if (extra === undefined) continue
        const { meta: _meta, ...rest } = extra
        if (isMetaOnlyExtra(rest as Provider)) Reflect.deleteProperty(out, id)
        else out[id] = rest as Provider
      } else {
        const base: Provider = extra ?? { baseUrl: '', api: '', apiKey: '', models: [] }
        out[id] = { ...base, meta: meta as Provider['meta'] }
      }
    }
    return out
  }

  /** The profile entry id that owns this adapter row — its settings namespace. */
  private rowId(): string {
    const editor = this.ctx.get('configEditor') as DshConfigEditor
    const row = editor.configuration().find(({ entry }) => entry.options.name === '@lucky/dsh-providers')
    if (!row) throw new Error('lucky providers row is missing from the profile')
    return row.entry.options.id
  }

  private async writeExtra(id: string, extra: Provider | undefined): Promise<void> {
    await this.settings().mutate(this.rowId(), [
      extra === undefined
        ? { op: 'unset', path: ['extras', id] }
        : { op: 'set', path: ['extras', id], value: extra },
    ])
  }

  /** One settings layer's provider profiles under the pi-ai namespace. */
  private profilesIn(layer: 'value' | 'user'): Record<string, PiAiProfile> {
    const view = this.described().find(d => d.ns === this.namespace())
    const providers = (view?.[layer] as { providers?: unknown } | undefined)?.providers
    return providers !== null && typeof providers === 'object' ? (providers as Record<string, PiAiProfile>) : {}
  }

  /** The section's configured provider profiles (the effective value: profile
   *  rows the composition or the user layer supplies alike). */
  private profiles(): Record<string, PiAiProfile> {
    return this.profilesIn('value')
  }

  /** The user layer alone — what an edit merges over instead of copying the
   *  effective value's defaults into the profile patch. */
  private userProfiles(): Record<string, PiAiProfile> {
    return this.profilesIn('user')
  }

  /** Resolve one profile's key through the credential store. */
  private async resolveKey(refName: string | undefined): Promise<string> {
    if (!refName) return ''
    try {
      return (await this.credentials().resolve(credentialRef(refName)))?.value ?? ''
    } catch {
      /* unreadable ref — keyless until a key is stored */
    }
    return ''
  }

  /** Store one key through the credential seam. A refusal propagates so the
   *  caller's write fails loud instead of pretending it persisted. */
  private async storeCredential(ref: string, value: string): Promise<void> {
    await setStoredCredential(this.ctx as unknown as AgentContext, ref, value)
  }

  /** Remove the credential this page manages (the derived ref only). A named
   *  env ref the profile inherited is never touched. */
  private async removeManagedCredential(id: string, profile: PiAiProfile | undefined, extra: Provider | undefined): Promise<void> {
    const ref = profile?.apiKeyEnv ?? (extra !== undefined ? deriveKeyRef(id) : undefined)
    if (ref === undefined || ref !== deriveKeyRef(id)) return
    const credentials = this.credentials()
    if (typeof credentials.describe !== 'function' || typeof credentials.unset !== 'function') return
    const info = await credentials.describe(credentialRef(ref))
    if (!info.configured || info.writable === false) return
    await credentials.unset(credentialRef(ref))
  }

  /** One configured profile as a writable row, with its lucky-only facts. */
  private async profileRow(key: string, profile: PiAiProfile, extra: Provider | undefined): Promise<AgentProviderRow> {
    const row: DshProviderRow = {
      id: key,
      baseUrl: profile.baseURL ?? '',
      api: LUCKY_API[profile.api ?? ''] ?? 'openai_chat',
      apiKey: await this.resolveKey(profile.apiKeyEnv),
      models: [
        ...(profile.models ?? []).map(modelFromPiAi),
        ...(extra?.models ?? []).map(modelFromLucky),
      ],
    }
    if (profile.displayName) row.displayName = profile.displayName
    if (profile.apiKeyEnv) row.credentialRef = profile.apiKeyEnv
    return withExtra(row, extra)
  }

  /** A provider the section carries no profile for (no chat models) — its
   *  lucky-only record is the whole row. */
  private async extraRow(key: string, extra: Provider): Promise<AgentProviderRow> {
    const route = this.routeFacts(key)
    const apiKey = extra.apiKey || await this.resolveKey(route.reference ?? deriveKeyRef(key))
    const row: DshProviderRow = {
      id: key,
      baseUrl: extra.baseUrl || (route.baseUrl ?? ''),
      api: extra.api,
      apiKey,
      models: extra.models.map(modelFromLucky),
    }
    if (extra.displayName) row.displayName = extra.displayName
    return withExtra(row, extra)
  }

  /** Configured routes the pi-ai section does not carry — the dsh-shipped
   *  routes (`deepseek-official`, its account sibling, …), exactly the set
   *  dsh's own Models page joins: a directory entry is listed when its
   *  settings namespace resolves a profile, an undeclared registered route is
   *  listed while active, and the account route only while it authenticates
   *  and lists models (dsh's own Models page filter). Everything stateful is a
   *  read-through of the host's own seams — the route's profile facts from
   *  the settings namespace its directory entry addresses, the key from the
   *  credential store, and the model list from the llm registry. */
  private async shippedRows(configured: Set<string>, extras: Record<string, Provider | undefined>): Promise<DshProviderRow[]> {
    const llm = this.llm()
    const descriptors = new Map(this.described().map(d => [d.ns, d]))
    const directory = new Map(llm.listConfigurableProviders().map(e => [e.provider, e]))
    const registered = new Map(llm.listProviders().map(p => [p.id, p]))
    const ids = [
      ...directory.keys(),
      ...[...registered.keys()].filter(id => !directory.has(id)),
    ]
    const rows: DshProviderRow[] = []
    for (const id of ids) {
      if (configured.has(id)) continue
      const entry = directory.get(id)
      const settingsPath = entry?.settingsPath ?? []
      const descriptor = descriptors.get(entry?.settingsNs ?? '')
      const factsRaw = descriptor === undefined ? undefined : atPath(descriptor.value, settingsPath)
      const configuredInSection = descriptor !== undefined && factsRaw !== undefined
      if (!configuredInSection && !registered.has(id)) continue
      const listed = await this.listRouteModels(llm, id)
      // dsh's Models page keeps the account route only while it lists models.
      if (id === 'deepseek-account' && listed.length === 0) continue
      const facts = (factsRaw !== null && typeof factsRaw === 'object' ? factsRaw : {}) as {
        baseURL?: unknown
        displayName?: unknown
        api?: unknown
        apiKeyEnv?: unknown
        models?: unknown
      }
      const route = registered.get(id)
      const routeFacts = this.routeFacts(id)
      const apiKeyEnv = id === 'deepseek-account'
        ? undefined
        : typeof facts.apiKeyEnv === 'string' && facts.apiKeyEnv.length > 0
          ? facts.apiKeyEnv
          : routeFacts.reference
      const models: AgentProviderModel[] = listed.length > 0
        ? listed.map(m => ({
          id: m.id,
          name: m.name ?? m.id,
          input: modalityOf({ input: m.inputModalities }),
        }))
        : Array.isArray(facts.models)
          ? facts.models.flatMap((row): AgentProviderModel[] => {
            if (row === null || typeof row !== 'object') return []
            const m = row as { id?: unknown; name?: unknown; inputModalities?: unknown }
            if (typeof m.id !== 'string' || m.id.length === 0) return []
            return [{
              id: m.id,
              name: typeof m.name === 'string' && m.name.length > 0 ? m.name : m.id,
              input: modalityOf({ input: Array.isArray(m.inputModalities) ? m.inputModalities as string[] : undefined }),
            }]
          })
          : []
      const factsBaseUrl =
        typeof facts.baseURL === 'string' && facts.baseURL.length > 0
          ? facts.baseURL
          : (entry?.defaultBaseURL ?? '')
      const row: DshProviderRow = {
        id,
        baseUrl: factsBaseUrl || (routeFacts.baseUrl ?? ''),
        api:
          (typeof facts.api === 'string' ? LUCKY_API[facts.api] : undefined)
          ?? 'openai_chat',
        apiKey: await this.resolveKey(apiKeyEnv),
        displayName:
          typeof facts.displayName === 'string' && facts.displayName.length > 0
            ? facts.displayName
            : (entry?.displayName ?? route?.name ?? id),
        models,
        readOnly: true,
      }
      rows.push(withExtra(row, extras[id]))
    }
    return rows
  }

  /** One route's advertised models; a route whose catalog read fails simply
   *  contributes no models, as dsh's own model catalog isolates failures. */
  private async listRouteModels(
    llm: DshLlm,
    id: string,
  ): Promise<Array<{ id: string; name?: string; inputModalities?: string[] }>> {
    try {
      return await llm.listModels(id)
    } catch {
      return []
    }
  }

  /** Answer usage for the engine's own DeepSeek routes: the account route
   *  reads its signed-in wallet through the account service; API-key routes
   *  keep the provider source's balance query path. */
  async queryUsage(input: AgentProviderUsageRequest): Promise<AgentProviderUsageResult | undefined> {
    if (this.deepseekAuth()?.routeKind(input.id) !== 'account') return undefined
    const account = this.deepseekAccount()
    if (account === undefined) return undefined
    try {
      return mapAccountBalance(await account.getBalance(accountClientMetadata()))
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  }

  async list(): Promise<AgentProviderRow[]> {
    const configured = this.profiles()
    const extras = this.extras()
    const taken = new Set<string>(Object.keys(configured))
    const extraKeys = Object.entries(extras)
      .filter(([key, extra]) => !taken.has(key) && extra !== undefined && !isMetaOnlyExtra(extra))
      .map(([key]) => key)
    for (const key of extraKeys) taken.add(key)
    const [configuredRows, extraRows, shipped] = await Promise.all([
      Promise.all(Object.entries(configured).map(([key, profile]) => this.profileRow(key, profile, extras[key]))),
      Promise.all(extraKeys.map(key => this.extraRow(key, extras[key] as Provider))),
      this.shippedRows(taken, extras),
    ])
    return [...configuredRows, ...extraRows, ...shipped]
  }

  /** Write one provider row through dsh's own seams, in dsh's own profile
   *  shape: the section entry is the pi-ai profile, the key lands in the
   *  credential store under that profile's reference, and the lucky-only
   *  record (non-chat models, presentation) lands in this row's own
   *  profile settings. A rejected write throws to the caller. */
  private async write(id: string, row: AgentProviderRow): Promise<void> {
    const { id: _address, ...facts } = row
    const provider = facts as unknown as Provider
    const existing = this.userProfiles()[id]
    const desired = desiredProfile(id, provider, existing)
    const extra = extraOf(provider)
    // A partial update (the TTS engine route) carries no meta; the stored
    // usage query survives it, and setMeta is the writer that clears it.
    const previousExtra = this.extras()[id]
    if (extra.meta === undefined && previousExtra?.meta !== undefined) extra.meta = previousExtra.meta
    // Credential first: the section write is what wakes the adoption path, and
    // it resolves the credential by ref, so the other order races it. A key the
    // form echoed back unchanged needs no write (it may come from the launch
    // environment, which the credential seam refuses to overwrite).
    const keyEnv = desired?.apiKeyEnv ?? deriveKeyRef(id)
    if (provider.apiKey) {
      const current = await this.resolveKey(keyEnv)
      if (current !== provider.apiKey) await this.storeCredential(keyEnv, provider.apiKey)
    }
    await this.writeExtra(id, extra)
    await this.settings().mutate(this.namespace(), [
      desired
        ? { op: 'set', path: ['providers', id], value: desired }
        : { op: 'unset', path: ['providers', id] },
    ])
    this.describedView = undefined
  }

  async add(row: AgentProviderRow): Promise<void> {
    await this.write(row.id, row)
  }

  async update(id: string, row: AgentProviderRow): Promise<void> {
    await this.write(id, row)
  }

  /** Delete: the managed credential goes, the section profile is unset, and
   *  the lucky-only record is dropped. */
  async remove(id: string): Promise<void> {
    const profile = this.profiles()[id]
    const extra = this.extras()[id]
    await this.removeManagedCredential(id, profile, extra)
    await this.settings().mutate(this.namespace(), [
      { op: 'unset', path: ['providers', id] },
    ])
    this.describedView = undefined
    this.pendingMeta.delete(id)
    if (Object.hasOwn(this.config.extras.get(), id)) await this.writeExtra(id, undefined)
  }

  async setApiKey(id: string, value: string): Promise<void> {
    await this.storeCredential(deriveKeyRef(id), value)
  }

  /** Persist a provider's lucky meta (its usage query); an empty record clears
   *  it. Works for shipped routes too. The settings write is coalesced in the
   *  background — the dsh reconcile takes seconds and must not gate the route. */
  setMeta(id: string, meta: Record<string, unknown> | undefined): Promise<void> {
    this.pendingMeta.set(id, meta === undefined || Object.keys(meta).length === 0 ? undefined : meta)
    if (this.metaTimer !== undefined) clearTimeout(this.metaTimer)
    this.metaTimer = setTimeout(() => {
      this.metaTimer = undefined
      this.flushMeta()
    }, 120)
    this.metaTimer.unref()
    return Promise.resolve()
  }

  private flushMeta(): void {
    if (this.pendingMeta.size === 0) return
    const snapshot = new Map(this.pendingMeta)
    const stored = this.config.extras.get() as unknown as Record<string, Provider | undefined>
    const ops: SectionOp[] = []
    for (const [id, meta] of snapshot) {
      const extra = stored[id]
      if (meta === undefined) {
        if (extra === undefined) continue
        const { meta: _meta, ...rest } = extra
        ops.push(isMetaOnlyExtra(rest as Provider)
          ? { op: 'unset', path: ['extras', id] }
          : { op: 'set', path: ['extras', id], value: rest })
      } else {
        const base: Provider = extra ?? { baseUrl: '', api: '', apiKey: '', models: [] }
        ops.push({ op: 'set', path: ['extras', id], value: { ...base, meta: meta as Provider['meta'] } })
      }
    }
    this.metaFlushing = this.metaFlushing.then(async () => {
      try {
        if (ops.length > 0) await this.settings().mutate(this.rowId(), ops)
      } catch (e) {
        this.ctx.logger.warn(`lucky-providers: meta write failed: ${errorMessage(e)}`)
      }
      for (const [id, meta] of snapshot) {
        if (this.pendingMeta.get(id) === meta) this.pendingMeta.delete(id)
      }
      this.describedView = undefined
    })
  }

  /** dsh's own model discovery seam (`ctx.llm.discoverModels` over the
   *  llm-pi-ai namespace); protocol names are mapped from lucky's vocabulary
   *  here, keeping engine protocol details out of the generic seam. */
  async discoverModels(
    request: AgentProviderDiscoveryRequest,
    signal?: AbortSignal,
  ): Promise<AgentDiscoveredModel[]> {
    const llm = this.llm()
    if (llm.discoverModels === undefined) throw new Error('当前 agent 不支持模型列表发现')
    const api = request.api ? (PI_AI_PROTOCOL[request.api] ?? request.api) : undefined
    const models = await llm.discoverModels(
      this.namespace(),
      {
        ...(request.provider ? { provider: request.provider } : {}),
        ...(request.baseURL ? { baseURL: request.baseURL } : {}),
        ...(api ? { api } : {}),
        ...(request.apiKey ? { apiKey: request.apiKey } : {}),
      },
      signal,
    )
    return models.map(model => ({
      id: model.id,
      ...(model.name === undefined ? {} : { name: model.name }),
      ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
      ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
      ...(model.inputModalities === undefined ? {} : { inputModalities: [...model.inputModalities] }),
    }))
  }

  /** Fan out every seam that can move the merged view. One listener per booted
   *  tree is the consumer's job; this service only re-reads and notifies. */
  watch(listener: (rows: AgentProviderRow[]) => void): () => void {
    const refresh = (): void => {
      void this.list().then(listener).catch((e: unknown) => {
        this.ctx.logger.warn(`lucky-providers: watch list failed: ${errorMessage(e)}`)
      })
    }
    const off = [
      this.ctx.on('settings/document-updated', refresh),
      this.ctx.on('llm/adapters-updated', refresh),
      this.ctx.on('credentials/record-updated', refresh),
    ]
    return () => { for (const fn of off) fn() }
  }
}

/**
 * Plugin apply function — publishes the dsh-backed provider service on the
 * tree.
 */
export function apply(ctx: Context, config: ResolvedConfig): void {
  // The extras record is internal state, not a settings page.
  ctx.effect(
    () => (ctx.get('settings') as { configure(presentation: { auto?: boolean }, owner?: unknown): () => void })
      .configure({ auto: false }, ctx.fiber),
    'lucky-providers.settings',
  )
  new DshProviders(ctx, config)
}
