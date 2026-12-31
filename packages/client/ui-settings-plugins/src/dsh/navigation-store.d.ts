export const MINE_SIDEBAR_WIDTH_STORAGE_KEY: string

export interface NavigationInstance {
  getSnapshot(): { sidebarWidth: number | null }
  subscribe(listener: () => void): () => void
  readonly actions: Record<string, (...args: never[]) => void>
}

export function createNavigationStore(savedSidebarWidth?: number | null): {
  create(): NavigationInstance
}
