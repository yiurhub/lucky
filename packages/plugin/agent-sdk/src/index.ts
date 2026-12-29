/** The lucky-agent host plugin contract. A host plugin is a Cordis plugin
 *  (`apply` / `inject`) loaded from the lucky profile; the host provides
 *  `ctx.lucky`, the product services a plugin works against. The browser half
 *  of the same package declares `lucky.client` and exports `./client`. */

import type { Context } from '@deepseek-ai/cordis'
import type { AgentContext } from '@lucky/agent-contract'
import type * as events from '@lucky/events'
import type { LuckyConfig, Persona } from '@lucky/settings/store.js'
import type { TrayMenuItem } from '@lucky/contracts/tray.js'
import type { ScopedLogger } from '@lucky/util-core/logger.js'
import type { RegistryAdapterRegistration, RegistrySource } from '@lucky/registry'

/** The services every lucky-agent host plugin reads through `ctx.lucky`. */
export interface LuckyHost {
  /** The profile the plugin was installed into. */
  readonly profileDir: string
  /** The live lucky config (hot-reloaded by the settings store). */
  config(): LuckyConfig
  /** The process-wide bus; `plugins:changed` rides it after install/remove. */
  readonly events: typeof events.bus
  /** A scoped logger. */
  readonly log: ScopedLogger
  /** The live agent service tree, once the engine is up. */
  agent(): Promise<AgentContext>
  /** Session ids in the durable store. */
  sessions(): Promise<string[]>
  /** Every character card on disk. */
  personas(): Promise<Persona[]>
  /** One character card, or undefined. */
  persona(id: string): Promise<Persona | undefined>
  /** Register a custom install-source adapter; it appears in the sources UI
   *  beside the built-ins. Unregister on plugin disposal. */
  readonly adapters: {
    register(registration: RegistryAdapterRegistration): () => void
    /** Register a plugin-provided source row; enabled by default beside the
     *  built-ins. Unregister on plugin disposal. */
    registerSource(source: RegistrySource): () => void
  }
  /** The desktop tray's right-click menu; rows are read on every open. */
  readonly tray: {
    register(item: TrayMenuItem, click?: (id: string) => void | Promise<void>): () => void
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The lucky product services, provided by the host tree. */
    lucky: LuckyHost
  }
}

/** A host plugin module: the same Cordis shape as every other plugin. */
export interface PluginModule {
  /** Plugin identity for boot diagnostics. */
  name?: string
  apply(ctx: Context): void | Promise<void>
  inject?: string[]
}

export type { TrayMenuItem, TrayMenuChild } from '@lucky/contracts/tray.js'

