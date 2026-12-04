/** The lucky-agent host plugin tree, composed the way dsh composes a profile:
 *  the profile's `lucky.profile.bundles` patch layers, then the profile patch,
 *  then the home patch, loaded through Cordis' Loader/Include. `ctx.lucky` is
 *  the product service face; bundle rows resolve from the profile root. */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Group from '@deepseek-ai/cordis-plugin-group'
import Include, { type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { auditStartupEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import type { LuckyHost } from '@lucky/agent-sdk'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import { bus } from '@lucky/events'
import { getLuckyDir } from '@lucky/home-paths'
import { getPersona, listPersonas } from '@lucky/persona'
import { listPlugins, pluginRoot } from '@lucky/plugin-manager'
import { registerRegistryAdapter } from '@lucky/registry'
import { loadConfig } from '@lucky/settings/store.js'
import logger from '@lucky/util-core/logger.js'
import { clearTrayItems, registerTrayItem } from './tray.js'

const log = logger('lucky-plugins')

export interface HostPluginResult {
  loaded: string[]
  failed: Array<{ id: string; error: string }>
}

interface HostTree {
  ctx: Context
  includeId: string
}

interface Composed extends HostPluginResult {
  patches: PatchOptions[]
}

let tree: HostTree | null = null

const services: LuckyHost = {
  profileDir: pluginRoot(),
  config: () => loadConfig(),
  events: bus,
  log,
  agent: () => getAgentContext(),
  sessions: async () => (isAgentRuntimeReady() ? (await getAgentContext()).sessionConsole.ids() : []),
  personas: () => listPersonas(),
  adapters: { register: registration => registerRegistryAdapter(registration) },
  persona: id => getPersona(id),
  tray: { register: registerTrayItem },
}

/** Bundle patch layers in profile order, then the profile patch, then the
 *  home patch — the same layer order dsh applies. */
async function composePatches(): Promise<Composed> {
  const profileDir = pluginRoot()
  const patches: PatchOptions[] = []
  const loaded: string[] = []
  const failed: Array<{ id: string; error: string }> = []
  let bundles: string[] = []
  try {
    const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8')) as {
      lucky?: { profile?: { bundles?: string[] } }
    }
    bundles = manifest.lucky?.profile?.bundles ?? []
  } catch (e) {
    failed.push({ id: 'profile', error: e instanceof Error ? e.message : String(e) })
    return { patches, loaded, failed }
  }
  const installed = await listPlugins()
  for (const name of bundles) {
    const plugin = installed.find(row => row.id === name)
    if (plugin?.bundlePatches === undefined) {
      failed.push({ id: name, error: 'bundle has no lucky.bundle.patch' })
      continue
    }
    try {
      for (const file of plugin.bundlePatches) patches.push(...loadOverlayPatches('lucky', file))
      loaded.push(name)
    } catch (e) {
      failed.push({ id: name, error: e instanceof Error ? e.message : String(e) })
    }
  }
  const profilePatch = join(profileDir, 'cordis.patch.yml')
  if (existsSync(profilePatch)) patches.push(...loadOverlayPatches('lucky', profilePatch))
  const homePatch = join(getLuckyDir(), 'cordis.patch.yml')
  if (existsSync(homePatch)) patches.push(...loadOverlayPatches('lucky', homePatch))
  return { patches, loaded, failed }
}

function includeConfig(patches: PatchOptions[]): {
  path: string
  patches?: PatchOptions[]
} {
  const root = pluginRoot()
  mkdirSync(root, { recursive: true })
  const file = join(root, 'cordis.yml')
  if (!existsSync(file)) writeFileSync(file, '# lucky profile root — the tree is composed as patches\n[]\n', 'utf8')
  const path = pathToFileURL(file).href
  return patches.length > 0 ? { path, patches } : { path }
}

/** Profile-local import resolution: bare row names resolve from the profile
 *  root, so a bundle row loads the package installed there, not the backend's. */
class ProfileInclude extends Include {
  override import(name: string, getOuterStack?: () => string[]): unknown {
    const specifier = isAbsolute(name) ? pathToFileURL(name).href : name
    if (name.startsWith('.') || name.startsWith('cordis:')) return super.import(specifier, getOuterStack)
    const internal = this.ctx.loader.internal
    if (internal === undefined) return super.import(specifier, getOuterStack)
    return internal.import(specifier, this.ctx.baseUrl ?? `${pathToFileURL(pluginRoot()).href}/`, {})
  }
}

/** Boot the composed host tree once. Re-calling while it is live is a no-op;
 *  use {@link reloadLuckyPlugins} after an install/remove/update. */
export async function bootLuckyPlugins(): Promise<HostPluginResult> {
  if (tree !== null) return { loaded: [], failed: [] }
  const composed = await composePatches()
  const ctx = new Context()
  ctx.baseUrl = `${pathToFileURL(pluginRoot()).href}/`
  ctx.provide('lucky', services)
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = ProfileInclude
  ctx.loader.builtins.group = Group
  const includeId = await ctx.loader.create({
    name: 'cordis:include',
    config: includeConfig(composed.patches),
  })
  await ctx.loader.await()
  await auditStartupEntries(ctx, 'lucky')
  tree = { ctx, includeId }
  log.info(`host bundles loaded=${composed.loaded.length} failed=${composed.failed.length}`)
  return { loaded: composed.loaded, failed: composed.failed }
}

/** Recompose the live include against the current profile. */
export async function reloadLuckyPlugins(): Promise<HostPluginResult> {
  if (tree === null) return bootLuckyPlugins()
  clearTrayItems()
  const composed = await composePatches()
  const entry = tree.ctx.loader.resolve(tree.includeId)
  await entry.update({ config: includeConfig(composed.patches) })
  await tree.ctx.loader.await()
  return { loaded: composed.loaded, failed: composed.failed }
}

export { invokeTrayItem, listTrayItems } from './tray.js'

/** The live host tree, or null before the first boot. */
export function getPluginContext(): Context | null {
  return tree?.ctx ?? null
}
