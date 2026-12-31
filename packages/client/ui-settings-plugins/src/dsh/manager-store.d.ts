interface ObservableLike {
  getSnapshot(): unknown
  subscribe(listener: () => void): () => void
}

export interface PluginManagerHooks {
  readonly pluginManager: ObservableLike
  readonly configLedger: ObservableLike
  readonly pluginTabs: ObservableLike
  readonly configurations: ObservableLike
  readonly bundleDetails: ObservableLike
  readonly locale: ObservableLike
}

export interface PluginManagerFace {
  readonly hooks: PluginManagerHooks
  readonly resolveText: (text: string | Record<string, string>) => string
  readonly ensure: () => void
  readonly installFrom: (target: { spec: string; registry?: string; title: string; version: string }) => void
  [key: string]: unknown
}

export class PluginManagerController {
  constructor(ctx: unknown)
  readonly details: { reset(): void }
  getSnapshot(): {
    status: string
    packages: readonly {
      name: string
      official: boolean
      availability: string
      installed: boolean
      enabled: boolean
      readOnlyReason?: string
    }[]
  }
  load(): Promise<void>
  inject(ledger: unknown, tabs: unknown, resolveText: unknown): PluginManagerFace
  appendLog(chunk: unknown): void
  installProgress(progress: unknown): void
  updateProgress(progress: unknown): void
  dispose(): void
}
