import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  const { mkdtempSync } = await import('node:fs')
  const { join: joinPath } = await import('node:path')
  home.dir = mkdtempSync(joinPath(actual.tmpdir(), 'lucky-desktop-settings-'))
  return { ...actual, homedir: () => home.dir }
})
vi.mock('electron', () => ({
  app: { getPath: () => join(home.dir, 'userData') },
}))
vi.mock('pino', () => {
  const make = (): Record<string, unknown> => ({
    child: () => make(),
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
  })
  return {
    default: Object.assign(() => make(), {
      destination: () => ({}),
      transport: () => ({}),
      stdio: () => ({}),
    }),
  }
})

const { getDefaultSettings, loadSettings, saveSettings, SettingsPatchSchema } = await import('lucky-live2d/settings.js')

const settingsDir = (): string => join(home.dir, '.lucky')
const settingsFile = (): string => join(settingsDir(), 'live2d-config.json')

beforeEach(() => {
  rmSync(settingsDir(), { recursive: true, force: true })
})

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(() => {
  rmSync(home.dir, { recursive: true, force: true })
})

describe('desktop shell settings', () => {
  it('parses the schema defaults without creating a file', () => {
    const defaults = getDefaultSettings()
    expect(defaults).toMatchObject({
      sessionId: 'main',
      alwaysOnTop: true,
      ttsEnabled: true,
      autoPlayTTS: true,
      ttsVolume: 0.8,
      ttsSpeed: 1,
      chatInputIdleMs: 60_000,
    })
    expect(defaults.voiceInput).toEqual({
      enabled: true,
      modelId: 'sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20',
      hotkey: 't',
      autoSend: true,
    })
    expect(existsSync(settingsFile())).toBe(false)
  })

  it('writes defaults on first load and round-trips saved settings', () => {
    const loaded = loadSettings()
    expect(loaded).toEqual(getDefaultSettings())
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual(loaded)

    const modified = { ...loaded, sessionId: 'work', alwaysOnTop: false, ttsVolume: 0.25 }
    saveSettings(modified)
    expect(loadSettings()).toEqual(modified)
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual(modified)
  })

  it('fills missing nested defaults from a partial settings file', () => {
    mkdirSync(settingsDir(), { recursive: true })
    writeFileSync(settingsFile(), JSON.stringify({ alwaysOnTop: false, voiceInput: { enabled: false } }))
    const loaded = loadSettings()
    expect(loaded.alwaysOnTop).toBe(false)
    expect(loaded.sessionId).toBe('main')
    expect(loaded.voiceInput).toEqual({
      enabled: false,
      modelId: 'sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20',
      hotkey: 't',
      autoSend: true,
    })
  })

  it('self-heals a corrupt settings file with defaults', () => {
    mkdirSync(settingsDir(), { recursive: true })
    writeFileSync(settingsFile(), '{not json')
    const loaded = loadSettings()
    expect(loaded).toEqual(getDefaultSettings())
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual(loaded)
  })

  it('backs up a corrupt settings file before self-healing', () => {
    mkdirSync(settingsDir(), { recursive: true })
    writeFileSync(settingsFile(), '{not json')
    loadSettings()
    const backups = readdirSync(settingsDir()).filter(name => name.startsWith('live2d-config.json.corrupt.') && name.endsWith('.bak'))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(settingsDir(), backups[0]!), 'utf8')).toBe('{not json')
  })

  it('validates patch objects through SettingsPatchSchema', () => {
    expect(SettingsPatchSchema.parse({
      sessionId: 'work',
      baseUrl: 'https://backend.example',
      alwaysOnTop: false,
      ttsVolume: 0.5,
      voiceInput: { enabled: true, modelId: 'model', hotkey: 'Alt+V', autoSend: false },
    })).toEqual({
      sessionId: 'work',
      baseUrl: 'https://backend.example',
      alwaysOnTop: false,
      ttsVolume: 0.5,
      voiceInput: { enabled: true, modelId: 'model', hotkey: 'Alt+V', autoSend: false },
    })
    expect(SettingsPatchSchema.parse({})).toEqual({})
    expect(() => SettingsPatchSchema.parse({ baseUrl: 'not a url' })).toThrow()
    expect(() => SettingsPatchSchema.parse({ ttsVolume: 2 })).toThrow()
    expect(() => SettingsPatchSchema.parse({ ttsSpeed: 0.1 })).toThrow()
    expect(() => SettingsPatchSchema.parse({ chatInputIdleMs: 0 })).toThrow()
    expect(() => SettingsPatchSchema.parse({ voiceInput: { enabled: true } })).toThrow()
  })
})
