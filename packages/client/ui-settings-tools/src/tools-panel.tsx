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
  return (
    // The strip and the page share the panel's height: the strip keeps its
    // row, the page fills the rest and scrolls its own list.
    <div className={m('tools-panel')}>
      <NavTabs variant="cards" items={TOOL_TABS} active={tab} onChange={setTab} />
      {tab === 'skills' && <SkillsTab />}
      {tab === 'mcp' && <McpTab />}
      {tab === 'tools' && <ToolsTab />}
    </div>
  )
}
