// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const api = vi.hoisted(() => ({
  providerPresets: vi.fn<() => Promise<unknown[]>>(),
  discoverProviderModels: vi.fn(),
}))

vi.mock('@lucky/client-runtime/apis/providers.js', () => api)

const { ProviderPresetSelector } = await import('@lucky/ui-settings-providers/providers/provider-preset-selector.js')

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

describe('ProviderPresetSelector', () => {
  it('renders an adaptive preset skeleton while loading, then unifies search with SearchInput', async () => {
    let resolvePresets: (presets: unknown[]) => void = () => {}
    api.providerPresets.mockReturnValue(new Promise((resolve) => { resolvePresets = resolve }))
    const onPresetChange = vi.fn()
    render(<ProviderPresetSelector selectedPresetId="custom" onPresetChange={onPresetChange} />)

    const status = screen.getByRole('status', { name: '加载预设供应商' })
    expect(status.className).toContain('provider-preset-grid')
    expect(status.getAttribute('aria-busy')).toBe('true')
    expect(status.querySelectorAll('.is-skeleton').length).toBeGreaterThan(0)

    resolvePresets([
      { id: 'deepseek', name: 'DeepSeek', category: 'official', baseUrl: 'https://api.deepseek.com', api: 'openai_chat', models: [] },
      { id: 'qwen', name: 'Qwen', category: 'cn_official', baseUrl: 'https://dashscope.aliyuncs.com', api: 'openai_chat', models: [] },
    ])
    expect(await screen.findByRole('button', { name: /DeepSeek/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '搜索服务商' }))
    const search = screen.getByRole('searchbox', { name: '搜索服务商' }) as HTMLInputElement
    expect(search.type).toBe('search')
    fireEvent.change(search, { target: { value: 'qwen' } })
    expect(screen.queryByRole('button', { name: /DeepSeek/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Qwen/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '清空搜索' }))
    expect(search.value).toBe('')
    expect(screen.getByRole('button', { name: /DeepSeek/ })).toBeTruthy()

    fireEvent.change(search, { target: { value: 'nope' } })
    expect(screen.getByRole('status').textContent).toBe('没有匹配的服务商')

    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.queryByRole('searchbox', { name: '搜索服务商' })).toBeNull()
  })
})
