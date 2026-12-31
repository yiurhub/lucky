import { useState } from 'react'
import { NavTabs } from '@lucky/ui-primitives'
import type { NavItem } from '@lucky/ui-primitives'
import { PanelActivationProvider } from '@lucky/ui-settings/panels.js'
import { SkillsTab } from './tools/skills-tab'
import { McpTab } from './tools/mcp-tab'
import { ToolsTab } from './tools/tools-tab'
import css from './tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './tools/locales.js'

const m = makeScoped(css)

type ToolTab = 'skills' | 'mcp' | 'tools'

const TOOL_TAB_ITEMS: readonly { value: ToolTab; labelKey: string; icon: NavItem<ToolTab>['icon'] }[] = [
  { value: 'skills', labelKey: 'tabs.skills', icon: 'nav-skills' },
  { value: 'mcp', labelKey: 'tabs.mcp', icon: 'nav-mcp' },
  { value: 'tools', labelKey: 'tabs.tools', icon: 'terminal' },
]

export function ToolsPanel(): React.JSX.Element {
  const t = useT(NS)
  const tabs: readonly NavItem<ToolTab>[] = TOOL_TAB_ITEMS.map(({ labelKey, ...item }) => ({ ...item, label: t(labelKey) }))
  const [tab, setTab] = useState<ToolTab>('skills')
  // Keep visited panels mounted (hidden while inactive): each tab holds its
  // loaded rows and its event subscriptions, so switching back is instant and
  // remote changes still refresh a hidden tab.
  const [mounted, setMounted] = useState<ReadonlySet<ToolTab>>(() => new Set<ToolTab>(['skills']))
  const select = (next: ToolTab): void => {
    setTab(next)
    setMounted(prev => prev.has(next) ? prev : new Set(prev).add(next))
  }
  return (
    // The strip and the page share the panel's height: the strip keeps its
    // row, the page fills the rest and scrolls its own list.
    <div className={m('tools-panel')}>
      <NavTabs variant="cards" items={tabs} value={tab} onValueChange={select} />
      {mounted.has('skills') && (
        <PanelActivationProvider active={tab === 'skills'}>
          <SkillsTab hidden={tab !== 'skills'} />
        </PanelActivationProvider>
      )}
      {mounted.has('mcp') && (
        <PanelActivationProvider active={tab === 'mcp'}>
          <McpTab hidden={tab !== 'mcp'} />
        </PanelActivationProvider>
      )}
      {mounted.has('tools') && (
        <PanelActivationProvider active={tab === 'tools'}>
          <ToolsTab hidden={tab !== 'tools'} />
        </PanelActivationProvider>
      )}
    </div>
  )
}
