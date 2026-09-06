import { useState } from 'react';
import { NavTabs } from '@renderer/ui/primitives';
import type { NavItem } from '@renderer/ui/primitives';
import { SkillsTab } from './tools/skills-tab';
import { McpTab } from './tools/mcp-tab';
import { ToolsTab } from './tools/tools-tab';

type ToolTab = 'skills' | 'mcp' | 'tools';

const TOOL_TABS: readonly NavItem<ToolTab>[] = [
  { value: 'skills', label: 'Skills', icon: 'nav-skills' },
  { value: 'mcp', label: 'MCP', icon: 'nav-mcp' },
  { value: 'tools', label: 'Tools', icon: 'nav-tools' },
];

export function ToolsPanel(): React.JSX.Element {
  const [tab, setTab] = useState<ToolTab>('skills');
  return (
    <>
      <NavTabs variant="cards" items={TOOL_TABS} active={tab} onChange={setTab} />
      {tab === 'skills' && <SkillsTab />}
      {tab === 'mcp' && <McpTab />}
      {tab === 'tools' && <ToolsTab />}
    </>
  );
}
