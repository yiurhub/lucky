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
  it('parses the host-only schema defaults without creating a file', () => {
    const defaults = getDefaultSettings()
    expect(defaults).toEqual({
      sessionId: 'main',
      alwaysOnTop: true,
      petHidden: false,
    })
    expect(existsSync(settingsFile())).toBe(false)
  })

  it('writes defaults on first load and round-trips saved settings', () => {
    const loaded = loadSettings()
    expect(loaded).toEqual(getDefaultSettings())
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual(loaded)

    const modified = { ...loaded, sessionId: 'work', alwaysOnTop: false }
    saveSettings(modified)
    expect(loadSettings()).toEqual(modified)
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual(modified)
  })

  it('drops legacy client preferences from an existing settings file', () => {
    mkdirSync(settingsDir(), { recursive: true })
    writeFileSync(settingsFile(), JSON.stringify({
      alwaysOnTop: false,
      ttsEnabled: false,
      ttsVolume: 0.25,
      voiceInput: { enabled: false },
    }))
    const loaded = loadSettings()
    expect(loaded).toEqual({ sessionId: 'main', alwaysOnTop: false, petHidden: false })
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
      petHidden: true,
    })).toEqual({
      sessionId: 'work',
      baseUrl: 'https://backend.example',
      alwaysOnTop: false,
      petHidden: true,
    })
    expect(SettingsPatchSchema.parse({})).toEqual({})
    expect(() => SettingsPatchSchema.parse({ baseUrl: 'not a url' })).toThrow()
    // Client preferences are not host settings: the patch schema drops them.
    expect(SettingsPatchSchema.parse({ ttsEnabled: false, ttsVolume: 0.5 })).toEqual({})
  })
})
