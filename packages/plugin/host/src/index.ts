/** The lucky-agent host face on the dsh host tree.
 *
 *  Lucky plugins are ordinary dsh profile packages: their host half is a dsh
 *  bundle patch (`dsh.bundle.patch`) whose rows the active profile composes
 *  with `ctx.lucky` available. This row (inserted by
 *  `plugins/lucky-bundle/cordis.patch.yml`) provides that service — the
 *  product face (`config`, `events`, `agent`, `sessions`, `personas`,
 *  `adapters`, `persona`, `tray`) every lucky-agent host plugin injects — and
 *  relays dsh's plugin-manager events onto lucky's bus for the console. */

import { createRequire } from 'node:module'
import { bus } from '@lucky/events'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import type { LuckyHost } from '@lucky/agent-sdk'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-plugin-manager'
import { getPersona, listPersonas } from '@lucky/persona'
import { pluginRoot } from '@lucky/plugin-manager'
import { registerRegistryAdapter, registerRegistrySource } from '@lucky/registry'
import { loadConfig } from '@lucky/settings/store.js'
import logger from '@lucky/util-core/logger.js'
import { clearTrayItems, registerTrayItem } from './tray.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/plugin-host'

const log = logger('lucky-plugins')

/** One lucky built-in plugin the host mounts itself (not a dsh row). */
export interface BuiltinLuckyPlugin {
  id: string
  version?: string
  description?: string
}

const BUILTIN_LUCKY_PACKAGES = [
  '@lucky/cc-switch',
  '@lucky/tts-default',
  '@lucky/stt-default',
] as const

/** Built-in lucky plugins mounted by {@link apply}. */
export function builtinLuckyPlugins(): BuiltinLuckyPlugin[] {
  const require = createRequire(import.meta.url)
  return BUILTIN_LUCKY_PACKAGES.map((pkg) => {
    const manifest = require(`${pkg}/package.json`) as {
      name: string
      version?: string
      description?: string
    }
    return {
      id: manifest.name,
      ...(manifest.version === undefined ? {} : { version: manifest.version }),
      ...(manifest.description === undefined ? {} : { description: manifest.description }),
    }
  })
}

function makeServices(): LuckyHost {
  return {
    profileDir: pluginRoot(),
    config: () => loadConfig(),
    events: bus,
    log,
    agent: () => getAgentContext(),
    sessions: async () => (isAgentRuntimeReady() ? (await getAgentContext()).sessionConsole.ids() : []),
    personas: () => listPersonas(),
    adapters: {
      register: registration => registerRegistryAdapter(registration),
      registerSource: source => registerRegistrySource(source),
    },
    persona: id => getPersona(id),
    tray: { register: registerTrayItem },
  }
}

/** Provide `ctx.lucky` on the dsh host context and bridge dsh's plugin-manager
 *  events to lucky's event bus (the console's live install log and its
 *  `plugins:changed` refresh ride those frames). */
export function apply(ctx: Context): void {
  ctx.provide('lucky', makeServices())
  ctx.on('plugin-manager/install-state', (progress) => {
    bus.emit('plugin-manager:install-state', { requestId: String(progress.requestId), state: progress.phase })
  })
  ctx.on('plugin-manager/install-log', (chunk) => {
    if (chunk.requestId === undefined) return
    for (const line of chunk.text.split('\n')) {
      const trimmed = line.trimEnd()
      if (trimmed !== '') bus.emit('plugin-manager:install-log', { requestId: String(chunk.requestId), line: trimmed })
    }
  })
  ctx.on('plugin-manager/changed', () => {
    clearTrayItems()
    bus.emit('plugins:changed', {})
  })
}

export { invokeTrayItem, listTrayItems } from './tray.js'
