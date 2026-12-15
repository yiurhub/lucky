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
  AgentProviderModel,
  AgentProviderRow,
  AgentProvidersService,
} from '@lucky/agent-contract'
import { setStoredCredential } from '@lucky/dsh-core/credentials.js'
import { getLuckyDir } from '@lucky/home-paths'
import { getPreset, ROUTE_PRESET_ALIAS } from '@lucky/providers/presets.js'
import type { Model, Provider } from '@lucky/settings'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'
import {
  chatRows,
  deriveKeyRef,
  desiredProfile,
  effortsKey,
  LUCKY_API,
  modalityOf,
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
function writeSidecar(key: string, provider: Provider): void {
  const side = loadSide()
  const rows = sideRows(provider)
  const keepsOwnRow = rows.length > 0 || Boolean(provider.icon) || Boolean(provider.iconColor)
  if (isEmptyRow(provider) || (!keepsOwnRow && desiredProfile(key, provider))) Reflect.deleteProperty(side, key)
  else side[key] = { ...provider, apiKey: '', models: rows.length > 0 ? rows : provider.models }
  saveSide(side)
}

/** Presentation the contract has no slot for. The console's merged view reads
 *  it structurally; preset art is the only source, since no dsh seam carries
 *  a route's brand. */
export interface DshProviderRow extends AgentProviderRow {
  icon?: string
  iconColor?: string
  category?: string
  websiteUrl?: string
}

type SectionOp = { op: 'set'; path: string[]; value: unknown } | { op: 'unset'; path: string[] }

interface DshSettings {
  describe(): Array<{ ns: string; user?: unknown }>
  mutate(ns: string, ops: SectionOp[]): Promise<void>
}

interface DshCredentials {
  resolve(ref: unknown): Promise<{ value?: string } | undefined>
}

interface DshLlm {
  listProviders(): Array<{ id: string; name: string }>
  listConfigurableProviders(): Array<{
    provider: string
    displayName?: string
    settingsNs: string
    settingsPath?: readonly string[]
  }>
  listModels(provider: string): Promise<Array<{ id: string; name?: string; inputModalities?: string[] }>>
}

/** dsh's fixed settings namespace for provider profiles — a plugin constant,
 *  independent of the profile row's id. */
const PROVIDER_NS = 'llm-pi-ai'

/** One section profile as the contract's model row. */
function modelFromPiAi(row: PiAiModelRow): AgentProviderModel {
  const model: AgentProviderModel = { id: row.id, name: row.name ?? row.id, input: modalityOf(row) }
  if (typeof row.contextWindow === 'number') model.contextWindow = row.contextWindow
  if (typeof row.maxTokens === 'number') model.maxTokens = row.maxTokens
  if (Array.isArray(row.output)) model.output = row.output
  if (row.cost) model.cost = row.cost
  if (typeof row.url === 'string') model.url = row.url
  // Round-trip the effort declaration: a declared dict (or `false`) maps back
  // onto the schema's `effort` flag so re-projection is stable.
  if (row.reasoningEfforts !== undefined) model.effort = row.reasoningEfforts !== false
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

  /** The section's configured provider profiles (user layer). */
  private profiles(): Record<string, PiAiProfile> {
    const view = this.settings().describe().find(d => d.ns === this.namespace())
    return ((view?.user as { providers?: Record<string, PiAiProfile> } | undefined)?.providers) ?? {}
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

  /** Store one key. A write that keeps failing leaves the provider keyless
   *  (the Models page reports the key state it can read), as before. */
  private async storeCredential(ref: string, value: string): Promise<void> {
    try {
      await setStoredCredential(this.ctx as unknown as AgentContext, ref, value)
    } catch (e) {
      this.ctx.logger.warn(`lucky-providers: credential write failed for ${ref}: ${errorMessage(e)}`)
    }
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

  /** Registered host routes the section doesn't configure (`deepseek-official`,
   *  for one), projected as read-only rows so the list surfaces the default
   *  provider the embedded dsh host serves. Everything stateful is a
   *  read-through of the host's own seams — registered routes + advisory
   *  catalog from the llm registry, the route's profile (endpoint /
   *  display-name override) from the settings section its
   *  configurable-provider entry addresses, and the key from the credential
   *  store. Only presentation falls back to the curated preset, which no dsh
   *  seam carries. */
  private async shippedRows(configured: Set<string>): Promise<DshProviderRow[]> {
    const llm = this.llm()
    const sections = new Map(this.settings().describe().map(d => [d.ns, d.user]))
    const directory = new Map(llm.listConfigurableProviders().map(e => [e.provider, e]))
    const rows: DshProviderRow[] = []
    for (const route of llm.listProviders()) {
      if (configured.has(route.id)) continue
      const entry = directory.get(route.id)
      // The section profile this route's directory entry addresses (path walk
      // per the entry's settingsPath; the whole section when it names none).
      let profile: unknown = sections.get(entry?.settingsNs ?? '')
      for (const segment of entry?.settingsPath ?? []) {
        profile = (profile as Record<string, unknown> | undefined)?.[segment]
      }
      const facts = (profile ?? {}) as { baseURL?: unknown; displayName?: unknown }
      const preset = getPreset(ROUTE_PRESET_ALIAS[route.id] ?? route.id)
      const apiKey = await this.resolveKey(preset?.keyEnvVar)
      const row: DshProviderRow = {
        id: route.id,
        baseUrl: typeof facts.baseURL === 'string' && facts.baseURL ? facts.baseURL : (preset?.baseUrl ?? ''),
        api: preset?.api ?? 'openai_chat',
        apiKey,
        displayName:
          typeof facts.displayName === 'string' && facts.displayName
            ? facts.displayName
            : (entry?.displayName ?? route.name),
        models: (await llm.listModels(route.id)).map(m => ({
          id: m.id,
          name: m.name ?? m.id,
          input: modalityOf({ input: m.inputModalities }),
        })),
        readOnly: true,
      }
      if (preset?.icon) row.icon = preset.icon
      if (preset?.iconColor) row.iconColor = preset.iconColor
      if (preset?.category) row.category = preset.category
      if (preset?.websiteUrl) row.websiteUrl = preset.websiteUrl
      rows.push(row)
    }
    return rows
  }

  async list(): Promise<AgentProviderRow[]> {
    // The one boot-time heal lands before any reader sees the rows, so the
    // first turn's model lookup already reads the repaired projection.
    await this.ensureHealed()
    const configured = this.profiles()
    const rows: AgentProviderRow[] = []
    for (const [key, profile] of Object.entries(configured)) rows.push(await this.profileRow(key, profile))
    rows.push(...(await this.shippedRows(new Set(Object.keys(configured)))))
    return rows
  }

  /** Credential first, section second: writing the section is what wakes the
   *  adoption path, and it resolves the credential by ref, so the other order
   *  races it. */
  private async writeProfile(id: string, provider: Provider): Promise<void> {
    const desired = desiredProfile(id, provider)
    await this.storeCredential(deriveKeyRef(id), provider.apiKey || 'unused')
    try {
      await this.settings().mutate(this.namespace(), [
        desired
          ? { op: 'set', path: ['providers', id], value: desired }
          : { op: 'unset', path: ['providers', id] },
      ])
    } catch (e) {
      this.ctx.logger.warn(`lucky-providers: section write rejected for ${id}: ${errorMessage(e)}`)
    }
  }

  /** Project one row into the sidecar and the section. The sidecar goes first:
   *  the section write is what wakes the adoption path, and it must already see
   *  the rows the section cannot carry. `id` is the seam's address, not a
   *  provider fact, so it never reaches either store. */
  private async write(id: string, row: AgentProviderRow): Promise<void> {
    const { id: _address, ...facts } = row
    const provider = facts as unknown as Provider
    writeSidecar(id, provider)
    await this.writeProfile(id, provider)
  }

  async add(row: AgentProviderRow): Promise<void> {
    await this.write(row.id, row)
  }

  async update(id: string, row: AgentProviderRow): Promise<void> {
    await this.write(id, row)
  }

  /** Delete: the sidecar entry goes, the section row is unset, and the
   *  conventional ref keeps the empty-key placeholder (a write of an empty
   *  profile would otherwise leave an empty row behind on the sidecar). */
  async remove(id: string): Promise<void> {
    const side = loadSide()
    Reflect.deleteProperty(side, id)
    saveSide(side)
    await this.writeProfile(id, { baseUrl: '', apiKey: '', api: 'openai_chat', models: [] })
  }

  async setApiKey(id: string, value: string): Promise<void> {
    await setStoredCredential(this.ctx as unknown as AgentContext, deriveKeyRef(id), value)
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
      this.ctx.on('settings/document-updated', (ns: string) => {
        if (ns === this.namespace()) refresh()
      }),
      this.ctx.on('llm/adapters-updated', refresh),
      this.ctx.on('credentials/record-updated', refresh),
    ]
    return () => { for (const fn of off) fn() }
  }

  private healRun: Promise<void> | null = null

  /** One heal per booted tree; `list()` awaits it, so no reader needs a
   *  separate readiness handshake. */
  private ensureHealed(): Promise<void> {
    this.healRun ??= this.heal().catch((e: unknown) => {
      this.ctx.logger.warn(`lucky-providers: projection heal failed: ${errorMessage(e)}`)
    })
    return this.healRun
  }

  /** One boot heals what the stock Models page cannot: profiles whose effort
   *  declaration no longer matches the projection, and keyless local endpoints
   *  that need the non-empty-key placeholder pi-ai requires at call time.
   *  Correct rows are left untouched. */
  async heal(): Promise<void> {
    for (const [key, profile] of Object.entries(this.profiles())) {
      // Only for a profile that names no credential ref at all: a declared ref
      // that failed to resolve is a read miss, and writing the placeholder
      // over it would destroy the stored key.
      if (!profile.apiKeyEnv) await this.storeCredential(deriveKeyRef(key), 'unused')
      const row = await this.profileRow(key, profile)
      const desired = desiredProfile(key, row as unknown as Provider)
      if (!desired) continue
      const existing = new Map((profile.models ?? []).map(m => [m.id, m]))
      const stale = desired.models?.some(
        m => effortsKey(m.reasoningEfforts) !== effortsKey(existing.get(m.id)?.reasoningEfforts),
      )
      // Section only: the row here is the section projection, so rewriting the
      // sidecar from it would drop the provider art and non-chat rows it does
      // not carry.
      if (stale) await this.writeProfile(key, row as unknown as Provider)
    }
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
