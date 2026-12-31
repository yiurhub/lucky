/** The lucky host face on the dsh host tree.
 *
 *  Lucky plugins are ordinary dsh profile packages whose host half is a dsh
 *  bundle patch (`dsh.bundle.patch`) applied to the profile's Cordis tree.
 *  This row (inserted by `plugins/lucky-bundle/cordis.patch.yml`) provides
 *  lucky's product services directly on `ctx` — `tray`, `personas`,
 *  `adapters`, `luckyConfig` — forwards lucky's process bus events onto the
 *  Cordis context, and relays dsh's plugin-manager events onto lucky's bus
 *  for the console. dsh's own services (`tools`, `skills`, `sessionConsole`,
 *  `logger`, …) are already on `ctx`; there is no wrapper namespace. */

import { createRequire } from 'node:module'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-plugin-manager'
import type {
  AdaptersService,
  LuckyConfigService,
  PersonasService,
  TrayService,
} from '@lucky/agent-sdk'
import { bus } from '@lucky/events'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'
import type { LuckyConfig, Persona } from '@lucky/settings/store.js'
import type { TrayMenuItem } from '@lucky/contracts/tray.js'
import { getPersona, listPersonas } from '@lucky/persona'
import { registerRegistryAdapter, registerRegistrySource, type RegistryAdapterRegistration, type RegistrySource } from '@lucky/registry'
import { loadConfig } from '@lucky/settings/store.js'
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

/** Built-in lucky plugins mounted by the host. */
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

class Tray extends Service implements TrayService {
  constructor(ctx: Context) {
    super(ctx, 'tray')
  }

  register(item: TrayMenuItem, click?: () => void | Promise<void>): () => void {
    return registerTrayItem(item, click)
  }
}

class Personas extends Service implements PersonasService {
  constructor(ctx: Context) {
    super(ctx, 'personas')
  }

  list(): Promise<Persona[]> {
    return listPersonas()
  }

  get(id: string): Promise<Persona | undefined> {
    return getPersona(id)
  }
}

class Adapters extends Service implements AdaptersService {
  constructor(ctx: Context) {
    super(ctx, 'adapters')
  }

  register(registration: RegistryAdapterRegistration): () => void {
    return registerRegistryAdapter(registration)
  }

  registerSource(source: RegistrySource): () => void {
    return registerRegistrySource(source)
  }
}

class LuckyConfigStore extends Service implements LuckyConfigService {
  constructor(ctx: Context) {
    super(ctx, 'luckyConfig')
  }

  get(): LuckyConfig {
    return loadConfig()
  }
}

/** Provide lucky's product services on the host context, forward lucky's bus
 *  events to the Cordis context, and bridge dsh's plugin-manager events to
 *  lucky's bus (the console's live install log and `plugins:changed` refresh
 *  ride those frames). */
export function apply(ctx: Context): void {
  new Tray(ctx)
  new Personas(ctx)
  new Adapters(ctx)
  new LuckyConfigStore(ctx)
  // Lucky's process events reach host plugins the dsh way: `ctx.on(name, fn)`.
  ctx.effect(() => bus.onAny((event, payload) => {
    try {
      ctx.emit(event as never, payload as never)
    } catch (error) {
      log.warn(`event ${event} listener failed: ${errorMessage(error)}`)
    }
  }))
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
