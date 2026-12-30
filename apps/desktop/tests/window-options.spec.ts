import { afterEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  nativeImage: { createFromPath: vi.fn(() => ({ isEmpty: () => true })) },
  nativeTheme: { shouldUseDarkColors: false },
}))

vi.mock('electron', () => electron)

Object.defineProperty(process, 'resourcesPath', { configurable: true, value: 'C:/repo/resources' })

const {
  chromeFor,
  LIVE2D_CHROME,
  PET_CHROME,
  WINDOW_BACKGROUND_DARK,
  WINDOW_BACKGROUND_LIGHT,
  WINDOW_DEFAULTS,
  WINDOW_PRESETS,
  windowBackgroundColor,
} = await import('lucky-live2d/window-options.js')

afterEach(() => {
  electron.nativeTheme.shouldUseDarkColors = false
  vi.clearAllMocks()
})

describe('desktop window options', () => {
  it('follows the native theme for the opaque window background', () => {
    expect(windowBackgroundColor()).toBe(WINDOW_BACKGROUND_LIGHT)
    electron.nativeTheme.shouldUseDarkColors = true
    expect(windowBackgroundColor()).toBe(WINDOW_BACKGROUND_DARK)
  })

  it('keeps the pet chrome fixed, transparent and unthrottled', () => {
    expect(PET_CHROME).toMatchObject({
      width: WINDOW_DEFAULTS.width,
      height: WINDOW_DEFAULTS.height,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      hasShadow: false,
      thickFrame: false,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
        webviewTag: true,
      },
    })
    expect(PET_CHROME.minWidth).toBe(PET_CHROME.width)
    expect(PET_CHROME.maxHeight).toBe(PET_CHROME.height)
  })

  it('derives frameless and native chrome from a preset with overrides applied', () => {
    const frameless = chromeFor({
      width: 800,
      height: 600,
      title: 'panel',
      overrides: { resizable: true, backgroundColor: '#f8fafd' },
    })
    expect(frameless).toMatchObject({ ...LIVE2D_CHROME, resizable: true, backgroundColor: '#f8fafd' })
    expect(frameless.frame).toBe(false)
    expect(frameless.alwaysOnTop).toBe(false)

    const native = chromeFor({ width: 800, height: 600, title: 'panel', chrome: 'native' })
    expect(native).toMatchObject({
      transparent: false,
      frame: true,
      alwaysOnTop: false,
      resizable: true,
      minimizable: true,
      maximizable: true,
      skipTaskbar: false,
      hasShadow: true,
      backgroundColor: '#ffffff',
    })
  })

  it('defines the console, agents, ask and approval presets consistently', () => {
    expect(Object.keys(WINDOW_PRESETS)).toEqual(['console', 'agents', 'ask', 'approval'])
    for (const preset of Object.values(WINDOW_PRESETS)) {
      expect(preset.width).toBeGreaterThan(0)
      expect(preset.height).toBeGreaterThan(0)
      expect(preset.minWidth ?? preset.width).toBeLessThanOrEqual(preset.width)
      expect(preset.minHeight ?? preset.height).toBeLessThanOrEqual(preset.height)
      expect(preset.title.length).toBeGreaterThan(0)
      expect(preset.hideOnClose).toBe(true)
    }
    expect(WINDOW_PRESETS.console).toMatchObject({
      chrome: 'frameless',
      workAreaFraction: 0.8,
      minWidth: 720,
      maxWidth: 1280,
      overrides: { resizable: true, minimizable: true, maximizable: true },
    })
    expect(WINDOW_PRESETS.agents).toMatchObject({
      chrome: 'frameless',
      workAreaFraction: 0.85,
      overrides: { resizable: true, minimizable: true, maximizable: true },
    })
    expect(WINDOW_PRESETS.console.entryHtml).toBeUndefined()
    expect(WINDOW_PRESETS.agents.entryHtml).toBeUndefined()
    expect(WINDOW_PRESETS.ask.entryHtml).toBe('ask.html')
    expect(WINDOW_PRESETS.approval.entryHtml).toBe('approval.html')
    expect(WINDOW_PRESETS.ask.alwaysOnTop).toBeDefined()
    expect(WINDOW_PRESETS.approval.alwaysOnTop).toBeDefined()
  })
})
