import { useState } from 'react'
import { NavTabs } from '@lucky/ui-primitives'
import type { NavItem } from '@lucky/ui-primitives'
import { SkillsTab } from './tools/skills-tab'
import { McpTab } from './tools/mcp-tab'
import { ToolsTab } from './tools/tools-tab'
import css from './tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'

const m = makeScoped(css)

type ToolTab = 'skills' | 'mcp' | 'tools'

const TOOL_TABS: readonly NavItem<ToolTab>[] = [
  { value: 'skills', label: 'Skills', icon: 'nav-skills' },
  { value: 'mcp', label: 'MCP', icon: 'nav-mcp' },
  { value: 'tools', label: 'Tools', icon: 'nav-tools' },
]

export function ToolsPanel(): React.JSX.Element {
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
      <NavTabs variant="cards" items={TOOL_TABS} value={tab} onValueChange={select} />
      {mounted.has('skills') && <SkillsTab hidden={tab !== 'skills'} />}
      {mounted.has('mcp') && <McpTab hidden={tab !== 'mcp'} />}
      {mounted.has('tools') && <ToolsTab hidden={tab !== 'tools'} />}
    </div>
  )
}
