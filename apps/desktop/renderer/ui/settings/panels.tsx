// Settings panel registry — single source of truth for the nav. Adding a
// panel is one entry here (lazy import + value/label/icon/render); the
// capsule switch and page routing pick it up automatically. Panels are
// lazy so the settings window's first paint doesn't pay for the unused
// tabs (CodeMirror + JsonView + ECharts + Shiki + animejs).
import { lazy, memo } from 'react';
import type { ReactNode } from 'react';
import type { IconName } from '@renderer/ui/components/icon';
import type { NavItem } from '@renderer/ui/primitives';

// Panels are lazy AND memoized: the shell re-renders for toasts / settings
// echoes, and memo stops the active panel from rebuilding with it (the
// per-render fresh element from renderPanel would otherwise remount the
// whole subtree every time).
const GeneralPanel = memo(lazy(() => import('./general-panel').then((m) => ({ default: m.GeneralPanel }))));
const PersonasPanel = memo(lazy(() => import('./personas-panel').then((m) => ({ default: m.PersonasPanel }))));
const MemoryPanel = memo(lazy(() => import('./memory-panel').then((m) => ({ default: m.MemoryPanel }))));
const SessionsPanel = memo(lazy(() => import('./sessions-panel').then((m) => ({ default: m.SessionsPanel }))));
const UsagePanel = memo(lazy(() => import('./usage-panel').then((m) => ({ default: m.UsagePanel }))));
const ToolsPanel = memo(lazy(() => import('./tools-panel').then((m) => ({ default: m.ToolsPanel }))));
const ProvidersPanel = memo(lazy(() => import('./providers-panel').then((m) => ({ default: m.ProvidersPanel }))));
const TtsPanel = memo(lazy(() => import('./tts-panel').then((m) => ({ default: m.TtsPanel }))));
const GatewayPanel = memo(lazy(() => import('./gateway-panel').then((m) => ({ default: m.GatewayPanel }))));
const BackendPanel = memo(lazy(() => import('./backend-panel').then((m) => ({ default: m.BackendPanel }))));
const PermissionsPanel = memo(lazy(() => import('./permissions-panel').then((m) => ({ default: m.PermissionsPanel }))));
const AboutPanel = memo(lazy(() => import('./about-panel').then((m) => ({ default: m.AboutPanel }))));

export type Page =
  | 'general'
  | 'personas'
  | 'memory'
  | 'sessions'
  | 'usage'
  | 'tools'
  | 'providers'
  | 'tts'
  | 'gateway'
  | 'backend'
  | 'permissions'
  | 'about';

/** Raw chunk loaders per page (share the module cache with the lazy() imports
 *  above, so triggering one pre-fetches the chunk React.lazy will reuse). */
const PANEL_PREFETCH: Record<Page, () => Promise<unknown>> = {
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
};

/** Pre-fetch a panel's chunk so the first click mounts it instantly. Called
 *  on nav hover (intent) so the chunk is cached by the time the user clicks —
 *  no white screen, no skeleton, and only the panels actually approached load
 *  (keeps memory low vs. eager-loading every panel). */
export function prefetchPanel(page: Page): void {
  void PANEL_PREFETCH[page]?.().catch(() => {
    /* prefetch best-effort */
  });
}

export interface PanelDef {
  value: Page;
  label: string;
  icon: IconName;
  /** Home anchor — rendered via the status button, omitted from the capsule. */
  home?: boolean;
  /** Build the panel element. `navigate` jumps to another page. */
  render: (navigate: (page: Page) => void) => ReactNode;
}

/** Ordered nav list. The home entry stays first; capsule order follows. */
export const PANELS: readonly PanelDef[] = [
  {
    value: 'general',
    label: '通用',
    icon: 'nav-general',
    home: true,
    render: (nav) => <GeneralPanel navigate={nav} />,
  },
  { value: 'personas', label: '角色', icon: 'nav-personas', render: () => <PersonasPanel /> },
  { value: 'memory', label: '记忆', icon: 'nav-memory', render: () => <MemoryPanel /> },
  { value: 'sessions', label: '会话', icon: 'nav-sessions', render: () => <SessionsPanel /> },
  { value: 'usage', label: '用量', icon: 'nav-usage', render: () => <UsagePanel /> },
  { value: 'tools', label: '工具', icon: 'nav-tools', render: () => <ToolsPanel /> },
  { value: 'providers', label: '模型', icon: 'nav-models', render: () => <ProvidersPanel /> },
  { value: 'tts', label: '语音', icon: 'nav-tts', render: () => <TtsPanel /> },
  { value: 'gateway', label: '网关', icon: 'nav-gateway', render: () => <GatewayPanel /> },
  { value: 'backend', label: '配置', icon: 'nav-backend', render: () => <BackendPanel /> },
  { value: 'permissions', label: '权限', icon: 'nav-permissions', render: () => <PermissionsPanel /> },
  { value: 'about', label: '关于', icon: 'nav-about', render: () => <AboutPanel /> },
];

/** The home page (status-button anchor). */
export const HOME_PAGE: Page = PANELS[0].value;

/** Capsule nav items — every non-home panel, in registry order. */
export const CAPSULE_ITEMS: readonly NavItem<Page>[] = PANELS.filter((p) => !p.home).map((p) => ({
  value: p.value,
  label: p.label,
  icon: p.icon,
}));

/** Render the panel for a page (finds the entry, calls its render). */
export function renderPanel(page: Page, navigate: (page: Page) => void): ReactNode {
  return PANELS.find((p) => p.value === page)?.render(navigate);
}
