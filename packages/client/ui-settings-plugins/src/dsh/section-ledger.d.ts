export interface SectionObservable<T = unknown> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

export interface PluginSectionSnapshot {
  readonly label: string
  readonly entries: readonly {
    readonly id: string
    readonly label: string
    readonly packageName?: string
  }[]
  readonly ownedPackages?: readonly string[]
}

export interface PluginSectionRegistration {
  readonly id: string
  readonly order?: number
  readonly source: SectionObservable<PluginSectionSnapshot>
}

export function createSectionLedger(): {
  readonly registry: {
    register(registration: PluginSectionRegistration): () => void
  }
  readonly source: SectionObservable<readonly unknown[]>
}
