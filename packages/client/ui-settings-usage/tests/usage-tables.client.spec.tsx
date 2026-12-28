// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

const api = vi.hoisted(() => ({
  usageAggregate: vi.fn(),
  usageTrends: vi.fn(),
  usageRequestLogs: vi.fn(),
  usageProviderStats: vi.fn(),
  usageModelStats: vi.fn(),
}))

vi.mock('@lucky/client-runtime/apis/usage.js', () => api)

const { ModelStatsTable } = await import('@lucky/ui-settings-usage/usage/model-stats-table.js')
const { ProviderStatsTable } = await import('@lucky/ui-settings-usage/usage/provider-stats-table.js')

const clients: QueryClient[] = []

function renderWithQuery(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  clients.push(client)
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

afterEach(() => {
  cleanup()
  for (const client of clients.splice(0)) client.clear()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

describe('usage stats tables', () => {
  it('shows the error state when the backend read fails instead of 暂无数据', async () => {
    api.usageModelStats.mockResolvedValue(null)
    renderWithQuery(<ModelStatsTable range="7" />)

    expect(await screen.findByText('加载失败')).toBeTruthy()
    expect(screen.getByText('后端不可达')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
    expect(screen.queryByText('暂无数据')).toBeNull()
  })

  it('applies the module-scoped alignment classes to headers and cells', async () => {
    api.usageModelStats.mockResolvedValue([
      { model: 'gpt-4o', requests: 3, tokens: 1200, cost: 0.12, avgCostPerRequest: 0.04 },
    ])
    renderWithQuery(<ModelStatsTable range="7" />)

    const modelCell = await screen.findByText('gpt-4o')
    expect(modelCell.className).not.toBe('left mono')
    expect(modelCell.className).toMatch(/_left_/)
    expect(modelCell.className).toContain('mono')
    expect(screen.getByRole('columnheader', { name: '请求数' }).className).toMatch(/_right_/)
  })

  it('renders provider error state from a failed read', async () => {
    api.usageProviderStats.mockResolvedValue(null)
    renderWithQuery(<ProviderStatsTable range="7" />)

    expect(await screen.findByText('加载失败')).toBeTruthy()
    expect(screen.queryByText('暂无数据')).toBeNull()
  })
})
