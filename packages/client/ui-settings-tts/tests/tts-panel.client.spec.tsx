// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { EnginesInfo, TtsDecoders, TtsVoices } from '@lucky/client-runtime/apis/tts.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'

const api = vi.hoisted(() => ({
  ttsEngines: vi.fn<() => Promise<EnginesInfo>>(),
  ttsVoices: vi.fn<() => Promise<TtsVoices>>(),
  ttsDecoders: vi.fn<() => Promise<TtsDecoders | null>>(),
  setTtsDecoder: vi.fn<() => Promise<{ ok: boolean; error?: string }>>(),
  installFfmpeg: vi.fn<() => Promise<{ ok: boolean; error?: string }>>(),
  updateTtsEngine: vi.fn<() => Promise<{ ok: boolean; error?: string }>>(),
  deleteTtsEngine: vi.fn<() => Promise<{ ok: boolean; error?: string }>>(),
  addTtsVoice: vi.fn<() => Promise<{ ok: true; data: { voices: never[] } }>>(),
  deleteTtsVoice: vi.fn<() => Promise<{ ok: true; data: { voices: never[] } }>>(),
  updateTtsVoice: vi.fn<() => Promise<{ ok: true; data: { voices: never[] } }>>(),
}))
const events = vi.hoisted(() => ({
  handler: undefined as undefined | ((event: string, payload: unknown) => void),
}))

vi.mock('@lucky/client-runtime/apis/tts.js', () => api)
vi.mock('@lucky/client-runtime/apis/events.js', () => ({
  connectEvents: (onEvent: (event: string, payload: unknown) => void) => {
    events.handler = onEvent
    return () => { events.handler = undefined }
  },
}))

const { TtsPanel } = await import('@lucky/ui-settings-tts/tts-panel.js')

afterEach(() => {
  cleanup()
  events.handler = undefined
  document.body.replaceChildren()
  vi.clearAllMocks()
})

const DECODERS: TtsDecoders = {
  selected: 'wasm',
  installing: false,
  decoders: [
    { id: 'wasm', available: true, detail: '内置 WASM' },
    { id: 'ffmpeg', available: false, detail: '未安装 FFmpeg' },
  ],
}

describe('TtsPanel', () => {
  it('renders neutral skeleton markup while the initial reads are pending', () => {
    api.ttsEngines.mockReturnValue(new Promise<EnginesInfo>(() => {}))
    api.ttsVoices.mockReturnValue(new Promise<TtsVoices>(() => {}))
    api.ttsDecoders.mockReturnValue(new Promise<TtsDecoders | null>(() => {}))
    const view = render(<TtsPanel />)

    expect(screen.getByRole('heading', { name: '语音' })).toBeTruthy()
    const rows = view.container.querySelectorAll('.ui-data-row.is-skeleton')
    expect(rows).toHaveLength(3)
    const voices = view.container.querySelectorAll('.voice-card.is-skeleton')
    expect(voices).toHaveLength(2)
    for (const bone of [...rows, ...voices]) {
      const style = bone.getAttribute('style') ?? ''
      expect(bone.getAttribute('aria-hidden')).toBe('true')
      expect(style).not.toContain('--i')
      expect(style).not.toContain('hue')
    }
    expect(view.container.querySelector('.voice-card.is-voice')).toBeNull()
  })

  it('renders resolved decoders, engines and voice cards', async () => {
    api.ttsEngines.mockResolvedValue({
      active: 'edge/edge-tts',
      engines: [
        {
          id: 'edge/edge-tts',
          displayName: 'Edge TTS',
          providerId: 'edge',
          modelId: 'edge-tts',
          voice: 'zh-CN-XiaoxiaoNeural',
        },
        {
          id: 'openai/tts-1',
          displayName: 'OpenAI TTS',
          providerId: 'openai',
          modelId: 'tts-1',
          url: 'https://api.openai.com/v1',
          voice: 'alloy',
        },
      ],
      providers: [
        { id: 'edge', baseUrl: '' },
        { id: 'openai', baseUrl: 'https://api.openai.com/v1' },
      ],
    })
    api.ttsVoices.mockResolvedValue({
      edge: [{ id: 'zh-CN-XiaoxiaoNeural', name: '晓晓', description: '温暖女声' }],
      openai: [{ id: 'alloy', name: 'Alloy' }],
    })
    api.ttsDecoders.mockResolvedValue(DECODERS)
    const view = render(<TtsPanel />)

    expect(await screen.findByText('Edge TTS')).toBeTruthy()
    expect(screen.getByText('OpenAI TTS')).toBeTruthy()
    expect(view.container.querySelector('.ui-data-row-value')?.textContent).toBe('JS/WASM（默认）')
    expect(screen.getByText('内置 WASM')).toBeTruthy()
    expect(screen.getByText('当前启用')).toBeTruthy()
    expect(view.container.querySelectorAll('.ui-data-row.is-skeleton')).toHaveLength(0)
    expect(view.container.querySelectorAll('.voice-card.is-skeleton')).toHaveLength(0)

    const voices = view.container.querySelectorAll('.voice-card.is-voice')
    expect(voices).toHaveLength(1)
    expect(screen.getByText('晓晓')).toBeTruthy()
    expect(screen.getByText('温暖女声')).toBeTruthy()
    expect(screen.getByText('zh-CN-XiaoxiaoNeural')).toBeTruthy()
    expect(view.container.textContent).toContain('https://api.openai.com/v1 · voice: alloy')
    expect(await screen.findByText('晓晓')).toBeTruthy()

    fireEvent.click(screen.getByTitle('openai'))
    expect(await screen.findByText('Alloy')).toBeTruthy()
    expect(screen.queryByText('晓晓')).toBeNull()
    expect(view.container.querySelectorAll('.voice-card.is-voice')).toHaveLength(1)
  })

  it('renders the empty state when no engine or voice is configured', async () => {
    api.ttsEngines.mockResolvedValue({ active: '', engines: [], providers: [] })
    api.ttsVoices.mockResolvedValue({})
    api.ttsDecoders.mockResolvedValue(DECODERS)
    const view = render(<TtsPanel />)

    expect(await screen.findByText('还没有引擎')).toBeTruthy()
    expect(screen.getByText('该服务商还没有音色')).toBeTruthy()
    expect(view.container.querySelector('.ui-data-row-value')?.textContent).toBe('JS/WASM（默认）')
    const addVoice = screen.getByRole('button', { name: '+ 添加音色' })
    expect(addVoice.hasAttribute('disabled')).toBe(true)
    expect(view.container.querySelectorAll('.ui-data-row.is-skeleton')).toHaveLength(0)
    expect(view.container.querySelectorAll('.voice-card.is-skeleton')).toHaveLength(0)
    expect(view.container.querySelectorAll('.voice-card.is-voice')).toHaveLength(0)
  })

  it('refreshes decoder state from pushed install events instead of polling', async () => {
    api.ttsEngines.mockResolvedValue({ active: '', engines: [], providers: [] })
    api.ttsVoices.mockResolvedValue({})
    api.ttsDecoders.mockResolvedValueOnce(DECODERS)
    api.ttsDecoders.mockResolvedValueOnce({
      ...DECODERS,
      installing: true,
      decoders: [
        { id: 'wasm', available: true },
        { id: 'ffmpeg', available: false, detail: '未安装 FFmpeg' },
      ],
    })
    render(<TtsPanel />)
    expect(await screen.findByText('还没有引擎')).toBeTruthy()
    await vi.waitFor(() => { expect(api.ttsDecoders).toHaveBeenCalledTimes(1) })
    await vi.waitFor(() => { expect(typeof events.handler).toBe('function') })

    events.handler?.('tts.decoders-changed', { installing: true })
    await vi.waitFor(() => { expect(api.ttsDecoders).toHaveBeenCalledTimes(2) })
  })

  it('shows a failure toast when the pushed install settles with an error', async () => {
    api.ttsEngines.mockResolvedValue({ active: '', engines: [], providers: [] })
    api.ttsVoices.mockResolvedValue({})
    api.ttsDecoders.mockResolvedValue(DECODERS)
    const toasts: Array<{ text?: string }> = []
    const off = bus.on('ui:toast', (payload) => { toasts.push(payload as { text?: string }) })
    try {
      render(<TtsPanel />)
      expect(await screen.findByText('还没有引擎')).toBeTruthy()
      await vi.waitFor(() => { expect(typeof events.handler).toBe('function') })

      events.handler?.('tts.decoders-changed', { installing: false, ok: false, error: 'offline' })
      await vi.waitFor(() => { expect(toasts.length).toBe(1) })
      expect(toasts[0]?.text).toContain('offline')
    } finally {
      off()
    }
  })
})
