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
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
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
} from '@lucky/agent-contract'
import { setStoredCredential } from '@lucky/dsh-core/credentials.js'
import { getLuckyDir } from '@lucky/home-paths'
import type { Model, Provider } from '@lucky/settings'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'
import {
  chatRows,
  deriveKeyRef,
  desiredProfile,
  LUCKY_API,
  modalityOf,
  PI_AI_PROTOCOL,
  type PiAiModelRow,
  type PiAiProfile,
} from './section-profile.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-providers'

/** Waits for the llm registry and the config services it reads and writes. */
export const inject = ['llm', 'settings', 'credentials'] as const

/** Plugin configuration schema (no options — the section owns its config). */
export const Config = z.object({})

export interface ResolvedConfig extends Record<string, unknown> {}

// ── Sidecar: the rows the section cannot carry ───────────────────────
// The pi-ai section carries chat rows only, so every non-chat model (tts /
// image / video / audio / embedding), a provider whose models are all
// non-chat, and provider-level art live in lucky's own file. lucky reads it as
// a merge source; this adapter owns the write policy.

const log = logger('providers')
const SIDE_FILE = join(getLuckyDir(), 'provider-models.json')

/** One provider's rows the section drops, or [] when it drops none. */
function sideRows(provider: Provider): Model[] {
  const chat = new Set(chatRows(provider).map(r => r.id))
  return provider.models.filter(m => !chat.has(m.id))
}

/** A sidecar row with no facts at all — the empty record a delete leaves on
 *  disk. It must never surface as a provider (it would reappear on restart). */
function isEmptyRow(provider: Provider | undefined): boolean {
  return provider !== undefined
    && provider.models.length === 0
    && !provider.baseUrl
    && !provider.icon
    && !provider.iconColor
}

/** The whole sidecar. Unreadable reads as empty — a broken file must not cost
 *  the providers the section still carries. Empty tombstone rows from earlier
 *  deletes are dropped so they stop resurrecting as ghost providers. */
function loadSide(): Record<string, Provider> {
  try {
    const raw: unknown = JSON.parse(readFileSync(SIDE_FILE, 'utf-8'))
    const side = raw !== null && typeof raw === 'object' ? (raw as Record<string, Provider>) : {}
    for (const [key, row] of Object.entries(side)) if (isEmptyRow(row)) Reflect.deleteProperty(side, key)
    return side
  } catch {
    return {}
  }
}

function saveSide(side: Record<string, Provider>): void {
  try {
    writeFileSync(SIDE_FILE, JSON.stringify(side, null, 2))
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'rows the section cannot carry were not persisted')
  }
}

/** Persist the rows the section cannot carry for one provider. A custom icon
 *  is provider-level and the section profile never carries it, so the sidecar
 *  keeps the row alive even when it holds no non-chat models; the credential
 *  stays in the credential store, never in this file. An empty row (a delete)
 *  removes the sidecar entry instead of writing a ghost. */
function writeSidecar(key: string, provider: Provider, hasProfile: boolean): void {
  const side = loadSide()
  const rows = sideRows(provider)
  const keepsOwnRow = rows.length > 0 || Boolean(provider.icon) || Boolean(provider.iconColor)
  if (isEmptyRow(provider) || (!keepsOwnRow && hasProfile)) Reflect.deleteProperty(side, key)
  else side[key] = { ...provider, apiKey: '', models: rows.length > 0 ? rows : provider.models }
  saveSide(side)
}

/** Presentation the contract has no slot for. The console's merged view reads
 *  it structurally; the curated table supplies what a route's brand facts look
 *  like (dsh carries none). */
export interface DshProviderRow extends AgentProviderRow {
  icon?: string
  iconColor?: string
  category?: string
  websiteUrl?: string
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

class DshProviders extends Service implements AgentProvidersService {
  constructor(ctx: Context) {
    super(ctx, 'providers')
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

  /** The pi-ai adapter's fixed settings namespace. dsh-llm-pi-ai registers
   *  this constant itself; a profile row id may differ and is not the key. */
  private namespace(): string {
    return PROVIDER_NS
  }

  /** One settings layer's provider profiles under the pi-ai namespace. */
  private profilesIn(layer: 'value' | 'user'): Record<string, PiAiProfile> {
    const view = this.settings().describe().find(d => d.ns === this.namespace())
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
  private async removeManagedCredential(id: string, profile: PiAiProfile | undefined): Promise<void> {
    const ref = profile?.apiKeyEnv
    if (ref === undefined || ref !== deriveKeyRef(id)) return
    const credentials = this.credentials()
    if (typeof credentials.describe !== 'function' || typeof credentials.unset !== 'function') return
    const info = await credentials.describe(credentialRef(ref))
    if (!info.configured || info.writable === false) return
    await credentials.unset(credentialRef(ref))
  }

  /** One configured profile as a writable row. */
  private async profileRow(key: string, profile: PiAiProfile): Promise<AgentProviderRow> {
    const row: AgentProviderRow = {
      id: key,
      baseUrl: profile.baseURL ?? '',
      api: LUCKY_API[profile.api ?? ''] ?? 'openai_chat',
      apiKey: await this.resolveKey(profile.apiKeyEnv),
      models: (profile.models ?? []).map(modelFromPiAi),
    }
    if (profile.displayName) row.displayName = profile.displayName
    if (profile.apiKeyEnv) row.credentialRef = profile.apiKeyEnv
    return row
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
  private async shippedRows(configured: Set<string>): Promise<DshProviderRow[]> {
    const llm = this.llm()
    const descriptors = new Map(this.settings().describe().map(d => [d.ns, d]))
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
      const apiKeyEnv = id === 'deepseek-account'
        ? undefined
        : typeof facts.apiKeyEnv === 'string' && facts.apiKeyEnv.length > 0
          ? facts.apiKeyEnv
          : undefined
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
      const row: DshProviderRow = {
        id,
        baseUrl:
          typeof facts.baseURL === 'string' && facts.baseURL.length > 0
            ? facts.baseURL
            : (entry?.defaultBaseURL ?? ''),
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
      rows.push(row)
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

  async list(): Promise<AgentProviderRow[]> {
    const configured = this.profiles()
    const rows: AgentProviderRow[] = []
    for (const [key, profile] of Object.entries(configured)) rows.push(await this.profileRow(key, profile))
    rows.push(...(await this.shippedRows(new Set(Object.keys(configured)))))
    return rows
  }

  /** Write one provider row through dsh's own seams, in dsh's own profile
   *  shape: the section entry is the pi-ai profile, the key lands in the
   *  credential store under that profile's reference. A rejected write throws
   *  to the caller. */
  private async write(id: string, row: AgentProviderRow): Promise<void> {
    const { id: _address, ...facts } = row
    const provider = facts as unknown as Provider
    const existing = this.userProfiles()[id]
    const desired = desiredProfile(id, provider, existing)
    writeSidecar(id, provider, desired !== undefined)
    // Credential first: the section write is what wakes the adoption path, and
    // it resolves the credential by ref, so the other order races it. A key the
    // form echoed back unchanged needs no write (it may come from the launch
    // environment, which the credential seam refuses to overwrite).
    if (provider.apiKey && desired?.apiKeyEnv) {
      const current = await this.resolveKey(desired.apiKeyEnv)
      if (current !== provider.apiKey) await this.storeCredential(desired.apiKeyEnv, provider.apiKey)
    }
    await this.settings().mutate(this.namespace(), [
      desired
        ? { op: 'set', path: ['providers', id], value: desired }
        : { op: 'unset', path: ['providers', id] },
    ])
  }

  async add(row: AgentProviderRow): Promise<void> {
    await this.write(row.id, row)
  }

  async update(id: string, row: AgentProviderRow): Promise<void> {
    await this.write(id, row)
  }

  /** Delete: the managed credential goes, the section profile is unset, and
   *  the sidecar entry is dropped. */
  async remove(id: string): Promise<void> {
    const profile = this.profiles()[id]
    await this.removeManagedCredential(id, profile)
    await this.settings().mutate(this.namespace(), [
      { op: 'unset', path: ['providers', id] },
    ])
    const side = loadSide()
    Reflect.deleteProperty(side, id)
    saveSide(side)
  }

  async setApiKey(id: string, value: string): Promise<void> {
    await this.storeCredential(deriveKeyRef(id), value)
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
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    new DshProviders(ctx)
    return () => {}
  }, 'lucky-providers.apply()')
}
