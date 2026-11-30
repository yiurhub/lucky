/** The browser half of the lucky-agent plugin contract: the client plugin
 *  module, the console page and window shapes, and the registries a plugin
 *  contributes to. Type-only — the runtime lives in `@lucky/client-runtime`. */

export type {
  ClientPluginModule,
  ConsolePage,
  PetAction,
  PetSurface,
  PetTool,
  PluginWindow,
} from '@lucky/client-runtime/plugins/host.js'
export type {
  ExtensionRegistry,
  RegisteredEntry,
  RegisterOptions,
} from '@lucky/client-runtime/plugins/registry.js'
