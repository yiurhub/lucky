/** The build-generated built-in plugin roster (see vite.config.ts). */
declare module 'virtual:lucky-client-plugins' {
  import type { BuiltinPluginInfo, ClientPluginModule } from '@lucky/client-runtime/plugins/host.js'
  export interface BuiltinPluginRow {
    readonly id: string
    readonly windows: ReadonlyArray<string>
    readonly load: () => Promise<ClientPluginModule>
  }
  export const BUILTIN_PLUGINS: ReadonlyArray<BuiltinPluginRow>
  export const BUILTIN_PLUGIN_INFO: ReadonlyArray<BuiltinPluginInfo>
  /** Window documents owned by the shell; installed bundles do not boot there. */
  export const SHELL_WINDOWS: ReadonlyArray<string>
}
