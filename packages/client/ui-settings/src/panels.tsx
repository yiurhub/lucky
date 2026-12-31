// Settings page registry — the console shell reads it. Each built-in page is
// its own client plugin package and owns its panel; a lucky-agent plugin
// registers or overrides a page the same way. Panels are lazy so the console's
// first paint pays only for the page it shows.

import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import type { IconName, NavItem } from '@lucky/ui-primitives'
import { pages } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'

/** A page id — built-in or plugin-declared. */
export type Page = string

/** The home page (status-button anchor). */
export const HOME_PAGE = 'general'

/** Pre-fetch a panel's chunk so the first click mounts it instantly. Called
 *  on nav hover (intent) so the chunk is cached by the time the user clicks —
 *  no white screen, no skeleton, and only the panels actually approached load
 *  (keeps memory low vs. eager-loading every panel). */
export function prefetchPanel(page: Page): void {
  void pages.get(page)?.prefetch?.().catch(() => {
    /* prefetch best-effort */
  })
}

// The console shell hands its own setPage over here; the home panel's internal
// links route through it (its render is registered with no arguments).
let activeNavigate: (page: Page) => void = () => {}

/** Route a page's internal links through the shell's navigator. */
export function navigateTo(page: Page): void {
  activeNavigate(page)
}

/** Capsule nav items — every registered non-home page, in registry order. */
export function useCapsuleItems(): readonly NavItem<Page>[] {
  return useRegistry(pages)
    .filter(row => row.id !== HOME_PAGE)
    .map(row => ({ value: row.id, label: row.value.label, icon: row.value.icon as IconName }))
}

/** Render the registered page for `page`; also points the home panel's links
 *  at the shell's navigator. An unregistered id renders nothing. */
export function renderPanel(page: Page, navigate: (page: Page) => void): ReactNode {
  activeNavigate = navigate
  return pages.get(page)?.render() ?? null
}

// Whether the enclosing keep-alive panel is the visible one.
const PanelActiveContext = createContext(true)

/** Marks a kept-alive panel's active state so hooks inside the page can react
 *  to it being shown again without remounting. */
export function PanelActivationProvider({ active, children }: { active: boolean; children: ReactNode }): React.JSX.Element {
  return <PanelActiveContext.Provider value={active}>{children}</PanelActiveContext.Provider>
}

/** Whether the enclosing panel is currently the visible one. */
export function usePanelActive(): boolean {
  return useContext(PanelActiveContext)
}

/** Runs `refresh` when the enclosing panel transitions from hidden to visible
 *  — never on mount. The latest callback rides a ref so callers need not
 *  memoize it. */
export function useRefreshOnActivate(refresh: () => void): void {
  const active = usePanelActive()
  const refreshRef = useRef(refresh)
  useEffect(() => { refreshRef.current = refresh })
  const wasActive = useRef(active)
  useEffect(() => {
    const was = wasActive.current
    wasActive.current = active
    if (active && !was) refreshRef.current()
  }, [active])
}
