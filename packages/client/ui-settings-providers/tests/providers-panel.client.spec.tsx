// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Provider } from '@lucky/client-runtime/apis/providers.js'
import type { EnginesInfo } from '@lucky/client-runtime/apis/tts.js'

const api = vi.hoisted(() => ({
  providers: {
    listProviders: vi.fn<() => Promise<{ providers: Provider[]; defaultModel: string }>>(),
    removeProvider: vi.fn<() => Promise<{ ok: boolean; error?: string; status?: number }>>(),
    setDefaultProvider: vi.fn<() => Promise<{ ok: boolean; error?: string }>>(),
    providerPresets: vi.fn<() => Promise<unknown[]>>(),
    providerCatalog: vi.fn<() => Promise<null>>(),
    providerSources: vi.fn<() => Promise<never[]>>(),
    providerCatalogDetail: vi.fn<() => Promise<null>>(),
    providerUsageConfig: vi.fn<() => Promise<null>>(),
    queryProviderUsage: vi.fn<() => Promise<{ error: string }>>(),
    saveProviderUsage: vi.fn<() => Promise<{ ok: boolean }>>(),
    addProvider: vi.fn<() => Promise<{ ok: boolean }>>(),
    updateProvider: vi.fn<() => Promise<{ ok: boolean }>>(),
    discoverProviderModels: vi.fn<() => Promise<never[]>>(),
    providerIcons: vi.fn<() => Promise<never[]>>(),
  },
  tts: {
    ttsEngines: vi.fn<() => Promise<EnginesInfo>>(),
    updateTtsEngine: vi.fn<() => Promise<{ ok: boolean; error?: string }>>(),
  },
}))

vi.mock('@lucky/client-runtime/apis/providers.js', () => api.providers)
vi.mock('@lucky/client-runtime/apis/tts.js', () => api.tts)

const { ProvidersPanel } = await import('@lucky/ui-settings-providers/providers-panel.js')

const clients: QueryClient[] = []

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  clients.push(client)
  const view = render(
    <QueryClientProvider client={client}>
      <ProvidersPanel />
    </QueryClientProvider>,
  )
  return { view, client }
}

afterEach(() => {
  cleanup()
  for (const client of clients.splice(0)) client.clear()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

const PROVIDERS: Provider[] = [
  {
    id: 'openai',
    displayName: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    api: 'openai-completions',
    apiKey: '',
    source: 'local',
    models: [
      { id: 'gpt-4o', name: 'GPT-4o', input: ['text'] },
      { id: 'tts-1', name: 'TTS 1', input: ['tts'], output: ['audio'] },
    ],
  },
  {
    id: 'dsh-official',
    displayName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    api: 'openai-completions',
    apiKey: '',
    source: 'default',
    models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat', input: ['text'] }],
  },
]

describe('ProvidersPanel', () => {
  it('renders loaded provider cards, default badges and model groups', async () => {
    api.providers.listProviders.mockResolvedValue({ providers: PROVIDERS, defaultModel: 'openai/gpt-4o' })
    api.tts.ttsEngines.mockResolvedValue({
      active: 'openai/tts-1',
      engines: [{
        id: 'openai/tts-1',
        displayName: 'OpenAI TTS',
        providerId: 'openai',
        modelId: 'tts-1',
        url: 'https://api.openai.com/v1',
      }],
      providers: [],
    })
    api.providers.providerUsageConfig.mockResolvedValue(null)
    const { view } = renderPanel()

    expect(await screen.findByText('OpenAI')).toBeTruthy()
    expect(screen.getByText('DeepSeek')).toBeTruthy()
    expect(view.container.querySelectorAll('.hit-card.provider-card')).toHaveLength(2)
    expect(screen.getByText('2/2 个')).toBeTruthy()
    expect(screen.getByText('1 本地 · 1 DSH')).toBeTruthy()
    expect(view.container.querySelector('.hit-card.is-default')?.textContent).toContain('OpenAI')
    expect(screen.getByText('DSH 默认')).toBeTruthy()
    expect(screen.getByText('默认')).toBeTruthy()

    const chatGroup = screen.getByRole('group', { name: 'OpenAI 的对话模型' })
    expect(chatGroup.textContent).toContain('GPT-4o')
    expect(screen.getByRole('button', { name: 'GPT-4o' }).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: '下一个分类' }))
    const speechGroup = screen.getByRole('group', { name: 'OpenAI 的语音合成' })
    expect(speechGroup.textContent).toContain('TTS 1')
    const speechButton = screen.getByRole('button', { name: 'TTS 1' })
    expect(speechButton.getAttribute('aria-pressed')).toBe('true')
    expect(speechButton.getAttribute('title')).toBe('当前全局语音引擎')
  })

  it('renders the empty state when no provider is configured', async () => {
    api.providers.listProviders.mockResolvedValue({ providers: [], defaultModel: '' })
    api.tts.ttsEngines.mockResolvedValue({ active: '', engines: [], providers: [] })
    api.providers.providerUsageConfig.mockResolvedValue(null)
    renderPanel()

    expect(await screen.findByText('还没有 provider')).toBeTruthy()
    expect(screen.getByText('0/0 个')).toBeTruthy()
    expect(screen.getByText('0 本地 · 0 DSH')).toBeTruthy()
  })

  it('renders the error state with a retry action when the list fails', async () => {
    api.providers.listProviders.mockRejectedValue(new Error('backend unreachable'))
    api.tts.ttsEngines.mockResolvedValue({ active: '', engines: [], providers: [] })
    api.providers.providerUsageConfig.mockResolvedValue(null)
    renderPanel()

    expect(await screen.findByText('加载失败')).toBeTruthy()
    expect(screen.getByText('backend unreachable')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
  })
})
