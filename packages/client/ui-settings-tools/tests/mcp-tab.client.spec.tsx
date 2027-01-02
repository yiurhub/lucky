// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { McpServer } from '@lucky/client-runtime/apis/mcp.js'

const api = vi.hoisted(() => ({
  listMcpServers: vi.fn<() => Promise<McpServer[]>>(),
}))

vi.mock('@lucky/client-runtime/apis/mcp.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/client-runtime/apis/mcp.js')>()
  return { ...actual, ...api }
})
vi.mock('@lucky/client-runtime/core/api-client.js', () => ({
  connectEvents: () => () => {},
}))

const { McpTab } = await import('@lucky/ui-settings-tools/tools/mcp-tab.js')

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

describe('McpTab', () => {
  it('shows the shared inline loading indicator and adaptive skeleton while loading', () => {
    api.listMcpServers.mockReturnValue(new Promise<McpServer[]>(() => {}))
    const view = render(<McpTab />)
    expect(screen.getByText('加载中')).toBeTruthy()
    const meta = view.container.querySelector('.skills-zone-meta')
    const indicator = meta?.querySelector('.ui-loading-inline [data-loading-indicator]') as HTMLElement | null
    expect(indicator).toBeTruthy()
    expect(indicator?.style.getPropertyValue('--ui-loading-size')).toBe('')
    const status = screen.getByRole('status', { name: '加载中' })
    expect(status.getAttribute('aria-busy')).toBe('true')
    expect(view.container.querySelectorAll('.hit-card.is-skeleton').length).toBeGreaterThan(0)
  })
})
