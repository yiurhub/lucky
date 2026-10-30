// Settings panel registry — every console page is a `pages` entry, built-in or
// plugin. The built-ins register here at module load with a staggered `order`
// (10, 20, …) so nav order is the registry's, and a plugin row slots in
// without an edit. Panels are lazy so the console's first paint doesn't pay
// for the unused tabs (CodeMirror + JsonView + ECharts + Shiki + animejs).
import { lazy, memo } from 'react'
import type { ReactNode } from 'react'
import type { IconName, NavItem } from '@lucky/ui-primitives'
import { pages } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'

// Panels are lazy AND memoized: the shell re-renders for toasts / settings
// echoes, and memo stops the active panel from rebuilding with it (the
// per-render fresh element from renderPanel would otherwise remount the
// whole subtree every time).
const GeneralPanel = memo(lazy(() => import('./general-panel').then(m => ({ default: m.GeneralPanel }))))
const PersonasPanel = memo(lazy(() => import('./personas-panel').then(m => ({ default: m.PersonasPanel }))))
const MemoryPanel = memo(lazy(() => import('./memory-panel').then(m => ({ default: m.MemoryPanel }))))
const SessionsPanel = memo(lazy(() => import('./sessions-panel').then(m => ({ default: m.SessionsPanel }))))
const UsagePanel = memo(lazy(() => import('./usage-panel').then(m => ({ default: m.UsagePanel }))))
const ToolsPanel = memo(lazy(() => import('./tools-panel').then(m => ({ default: m.ToolsPanel }))))
const ProvidersPanel = memo(lazy(() => import('./providers-panel').then(m => ({ default: m.ProvidersPanel }))))
const TtsPanel = memo(lazy(() => import('./tts-panel').then(m => ({ default: m.TtsPanel }))))
const GatewayPanel = memo(lazy(() => import('./gateway-panel').then(m => ({ default: m.GatewayPanel }))))
const BackendPanel = memo(lazy(() => import('./backend-panel').then(m => ({ default: m.BackendPanel }))))
const PermissionsPanel = memo(lazy(() => import('./permissions-panel').then(m => ({ default: m.PermissionsPanel }))))
const AboutPanel = memo(lazy(() => import('./about-panel').then(m => ({ default: m.AboutPanel }))))

/** A page id — built-in or plugin-declared. */
export type Page = string

/** The home page (status-button anchor). */
export const HOME_PAGE = 'general'

/** Raw chunk loaders per built-in page (share the module cache with the lazy()
 *  imports above, so triggering one pre-fetches the chunk React.lazy reuses). */
const PANEL_PREFETCH: Record<string, () => Promise<unknown>> = {
  general: () => import('./general-panel'),
  personas: () => import('./personas-panel'),
  memory: () => import('./memory-panel'),
  sessions: () => import('./sessions-panel'),
  usage: () => import('./usage-panel'),
  tools: () => import('./tools-panel'),
  providers: () => import('./providers-panel'),
  tts: () => import('./tts-panel'),
  gateway: () => import('./gateway-panel'),
  backend: () => import('./backend-panel'),
  permissions: () => import('./permissions-panel'),
  about: () => import('./about-panel'),
}

/** Pre-fetch a panel's chunk so the first click mounts it instantly. Called
 *  on nav hover (intent) so the chunk is cached by the time the user clicks —
 *  no white screen, no skeleton, and only the panels actually approached load
 *  (keeps memory low vs. eager-loading every panel). */
export function prefetchPanel(page: Page): void {
  void PANEL_PREFETCH[page]?.().catch(() => {
    /* prefetch best-effort */
  })
}

// The console shell hands its own setPage over here; the home panel's internal
// links route through it (its render is registered with no arguments).
let activeNavigate: (page: Page) => void = () => {}
const goTo = (page: Page): void => { activeNavigate(page) }

const BUILT_IN_PANELS: ReadonlyArray<readonly [Page, string, IconName, () => ReactNode]> = [
  ['general', '通用', 'nav-general', () => <GeneralPanel navigate={goTo} />],
  ['personas', '角色', 'nav-personas', () => <PersonasPanel />],
  ['memory', '记忆', 'nav-memory', () => <MemoryPanel />],
  ['sessions', '会话', 'nav-sessions', () => <SessionsPanel />],
  ['usage', '用量', 'nav-usage', () => <UsagePanel />],
  ['tools', '工具', 'nav-tools', () => <ToolsPanel />],
  ['providers', '模型', 'nav-models', () => <ProvidersPanel />],
  ['tts', '语音', 'nav-tts', () => <TtsPanel />],
  ['gateway', '网关', 'nav-gateway', () => <GatewayPanel />],
  ['backend', '配置', 'nav-backend', () => <BackendPanel />],
  ['permissions', '权限', 'nav-permissions', () => <PermissionsPanel />],
  ['about', '关于', 'nav-about', () => <AboutPanel />],
]

BUILT_IN_PANELS.forEach(([id, label, icon, render], i) => {
  pages.register(id, { label, icon, render }, { order: (i + 1) * 10 })
})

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
