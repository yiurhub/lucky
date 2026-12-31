export interface SectionObservable {
  getSnapshot(): unknown
  subscribe(listener: () => void): () => void
}

export function createSectionLedger(): {
  readonly registry: unknown
  readonly source: SectionObservable
}
