/** Lucky builtin cc-switch plugin — the cc-switch provider source.
 *
 *  Lucky's provider layer is only the seam: sources, adapters and their routes
 *  live in `@lucky/registry` and `@lucky/providers`. This plugin implements the
 *  cc-switch source on the host context (`ctx.adapters`) —
 *  preset templates, model catalog rows, provider detail and icon bytes come
 *  from the locally installed cc-switch app. Removing this plugin leaves
 *  lucky's provider UI empty of cc-switch data; nothing about cc-switch lives
 *  in the core. */

import type { PluginModule } from '@lucky/agent-sdk'
import type {
  ProviderCatalogRow,
  ProviderDetailRow,
  ProviderIconItem,
  RegistryHit,
  RegistrySource,
} from '@lucky/registry'
import type { ProviderPresetItem } from '@lucky/providers/presets.js'
import { ccSwitchFormConfig, ccSwitchIcon, ccSwitchIcons, ccSwitchPresets, ccSwitchUsageConfig, warmCcSwitch } from './cc-switch.js'
import { nativeUsageQuery, usageScriptDefaults } from './usage-query.js'

/** Plugin name — must match the package name for plugin loading. */
export const name = '@lucky/cc-switch'

/** The host service this plugin contributes to (`ctx.adapters`). */
export const inject: PluginModule['inject'] = ['adapters']

const SOURCE_ID = 'cc-switch'
const ADAPTER_ID = 'cc-switch'
const SIBLING_MODEL_CAP = 50

const EMPTY_PRESETS: readonly ProviderPresetItem[] = []
const EMPTY_ICONS: readonly ProviderIconItem[] = []

function presets(): readonly ProviderPresetItem[] {
  return ccSwitchPresets() ?? EMPTY_PRESETS
}

function search(src: RegistrySource, q: string): RegistryHit[] {
  const query = q.trim().toLowerCase()
  return presets()
    .filter(p => query.length < 2 || `${p.id} ${p.name} ${p.baseUrl} ${p.models.join(' ')}`.toLowerCase().includes(query))
    .map(p => ({
      id: p.id,
      identifier: `preset/${p.id}`,
      registryId: src.id,
      name: p.name,
      description: `${p.baseUrl} · ${p.models.length} models`,
      source: SOURCE_ID,
      trust: 'builtin' as const,
    }))
}

function catalog(src: RegistrySource, q: string): ProviderCatalogRow[] {
  void src
  const query = q.trim().toLowerCase()
  const rows: ProviderCatalogRow[] = []
  for (const p of presets()) {
    const text = `${p.id} ${p.name} ${p.baseUrl} ${p.models.join(' ')}`.toLowerCase()
    if (query.length >= 2 && !text.includes(query)) continue
    for (const m of p.models) {
      rows.push({
        providerId: p.id,
        providerName: p.name,
        model: { id: m, name: m, input: ['text'], toolCall: true },
        baseUrl: p.baseUrl,
        api: p.api,
        ...(p.icon ? { icon: p.icon } : {}),
        ...(p.iconColor ? { iconColor: p.iconColor } : {}),
        ...(p.category ? { category: p.category } : {}),
        ...(p.websiteUrl ? { websiteUrl: p.websiteUrl } : {}),
      })
    }
  }
  return rows
}

function detail(_src: RegistrySource, providerId: string, modelId?: string): ProviderDetailRow | null {
  const cc = presets().find(p => p.id === providerId)
  if (cc === undefined) return null
  return {
    providerName: cc.name,
    baseUrl: cc.baseUrl,
    api: cc.api,
    ...(cc.websiteUrl ? { websiteUrl: cc.websiteUrl } : {}),
    ...(cc.icon ? { icon: cc.icon } : {}),
    ...(cc.iconColor ? { iconColor: cc.iconColor } : {}),
    ...(modelId ? { model: { id: modelId, name: modelId } } : {}),
    siblingModels: cc.models.slice(0, SIBLING_MODEL_CAP).map(id => ({ id, name: id })),
  }
}

/** Register the cc-switch provider source and its adapter through the lucky
 *  host plugin API; effects dispose both on plugin disposal. */
export const apply: PluginModule['apply'] = (ctx) => {
  ctx.effect(() => ctx.adapters.registerSource({
    id: SOURCE_ID,
    kind: 'provider',
    name: 'cc-switch',
    baseUrl: '',
    builtin: true,
    adapter: ADAPTER_ID,
  }))
  ctx.effect(() => ctx.adapters.register({
    meta: {
      id: ADAPTER_ID,
      kind: 'provider',
      label: 'cc-switch',
      sub: '本机 cc-switch 应用的预置、模型与图标',
      baseUrlRequired: false,
      searchable: true,
    },
    search: (src, q) => Promise.resolve(search(src, q)),
    presets: () => presets(),
    form: () => ccSwitchFormConfig() ?? undefined,
    icon: slug => ccSwitchIcon(slug),
    icons: () => ccSwitchIcons() ?? EMPTY_ICONS,
    catalog: (src, q) => Promise.resolve(catalog(src, q)),
    detail: (src, providerId, modelId) => Promise.resolve(detail(src, providerId, modelId)),
    usageQuery: async (provider, script, signal) => {
      const config = ccSwitchUsageConfig()
      return config === null ? undefined : await nativeUsageQuery(provider, script, signal, config)
    },
    usageScriptDefaults: (baseUrl) => {
      const config = ccSwitchUsageConfig()
      return config === null ? undefined : usageScriptDefaults(baseUrl, config)
    },
    usageConfig: () => ccSwitchUsageConfig() ?? undefined,
  }))
  // Warm the extraction off the plugin-apply path so the first provider/usage
  // config request reads the in-memory extract (the exe walk runs once per mtime).
  ctx.effect(() => {
    const warm = setImmediate(() => { warmCcSwitch() })
    warm.unref()
    return () => { clearImmediate(warm) }
  }, 'cc-switch.warm')
}
