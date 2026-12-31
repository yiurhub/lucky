/** The lucky-agent host plugin contract. A host plugin is an ordinary dsh
 *  Cordis plugin (`apply` / `inject`) running on the host context: dsh's own
 *  services (`ctx.tools`, `ctx.skills`, `ctx.agents`, `ctx.sessionConsole`,
 *  `ctx.logger`, `ctx.on`) and lucky's product services (`ctx.tray`,
 *  `ctx.personas`, `ctx.adapters`, `ctx.luckyConfig`) sit directly on `ctx`.
 *  The browser half of the same package declares `lucky.client` and exports
 *  `./client`. */

import type { Context } from '@deepseek-ai/cordis'
import type { LuckyConfig, Persona } from '@lucky/settings/store.js'
import type { TrayMenuItem } from '@lucky/contracts/tray.js'
import type { RegistryAdapterRegistration, RegistrySource } from '@lucky/registry'

/** The desktop tray's right-click menu (`ctx.tray`): one row per registration,
 *  read on every menu open; the disposer unregisters it on plugin disposal. */
export interface TrayService {
  register(item: TrayMenuItem, click?: () => void | Promise<void>): () => void
}

/** Character cards on disk (`ctx.personas`). */
export interface PersonasService {
  list(): Promise<Persona[]>
  get(id: string): Promise<Persona | undefined>
}

/** Provider-catalog install sources and their adapters (`ctx.adapters`). */
export interface AdaptersService {
  /** Register a custom install-source adapter; it appears in the sources UI
   *  beside the built-ins. Unregister on plugin disposal. */
  register(registration: RegistryAdapterRegistration): () => void
  /** Register a plugin-provided source row; enabled by default beside the
   *  built-ins. Unregister on plugin disposal. */
  registerSource(source: RegistrySource): () => void
}

/** The live lucky configuration store (`ctx.luckyConfig`, hot-reloaded from
 *  `~/.lucky/config.json`). */
export interface LuckyConfigService {
  get(): LuckyConfig
}

/** The host context a lucky-agent host plugin runs on: dsh's Cordis context
 *  plus lucky's product services, provided by `@lucky/plugin-host`. */
export interface LuckyContext extends Context {
  /** The desktop tray's plugin rows. */
  tray: TrayService
  /** Character cards on disk. */
  personas: PersonasService
  /** Provider-catalog sources and adapters. */
  adapters: AdaptersService
  /** The live lucky configuration. */
  luckyConfig: LuckyConfigService
}

/** A host plugin module: the same Cordis shape as every other plugin. */
export interface PluginModule {
  /** Plugin identity for boot diagnostics. */
  name?: string
  apply(ctx: LuckyContext): void | Promise<void>
  inject?: string[]
}

export type { TrayMenuItem } from '@lucky/contracts/tray.js'
