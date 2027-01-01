// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

const api = vi.hoisted(() => ({
  listTools: vi.fn(),
  toggleTool: vi.fn(),
}))

vi.mock('@lucky/client-runtime/apis/tools.js', () => api)
vi.mock('@lucky/client-runtime/core/api-client.js', () => ({
  connectEvents: () => () => {},
}))

const { ToolsTab } = await import('@lucky/ui-settings-tools/tools/tools-tab.js')

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

describe('ToolsTab', () => {
  it('renders each tool enabled state through the shared Badge tag', async () => {
    api.listTools.mockResolvedValue({
      tools: [
        { name: 'read_file', description: 'Read a file', enabled: true, source: 'builtin', toggleable: true },
        { name: 'web_search', description: 'Search the web', enabled: false, source: 'agent', toggleable: true },
      ],
      enabled: {},
    })
    render(<ToolsTab />)
    const enabled = await screen.findByText('启用')
    expect(enabled.className).toContain('ui-badge')
    expect(enabled.className).toContain('ui-badge-outline-success')
    expect(enabled.closest('.hit-card-tags')).toBeTruthy()
    expect(enabled.querySelector('svg')).toBeTruthy()
    const disabled = screen.getByText('已关闭')
    expect(disabled.className).toContain('ui-badge')
    expect(disabled.className).toContain('ui-badge-outline')
    expect(disabled.closest('.hit-card-tags')).toBeTruthy()
  })
})
