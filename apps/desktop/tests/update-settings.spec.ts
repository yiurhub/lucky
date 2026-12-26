import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DESKTOP_SETTINGS_VERSION,
  DesktopSettingsFileError,
  DesktopUpdateSettings,
} from 'lucky-live2d/update-settings.js'

const roots: string[] = []

function fixture(defaultChannel?: 'stable' | 'nightly') {
  const root = mkdtempSync(join(tmpdir(), 'lucky-desktop-channel-'))
  roots.push(root)
  return { root, settings: new DesktopUpdateSettings(root, defaultChannel) }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('DesktopUpdateSettings', () => {
  it('reports the default channel for a missing file without creating it', () => {
    const { root, settings } = fixture()
    expect(settings.path).toBe(join(root, 'desktop', 'settings.json'))
    expect(settings.load()).toEqual({ kind: 'ready', channel: 'nightly', unlocked: false, configVersion: '0' })
    expect(existsSync(settings.path)).toBe(false)

    const stable = new DesktopUpdateSettings(root, 'stable')
    expect(stable.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked: false, configVersion: '0' })
  })

  it('saves the channel while preserving unknown fields and earlier update keys', () => {
    const { root, settings } = fixture()
    mkdirSync(join(root, 'desktop'), { recursive: true })
    writeFileSync(settings.path, JSON.stringify({
      version: DESKTOP_SETTINGS_VERSION,
      updates: { channel: 'nightly', extra: true },
      other: 4,
    }))
    expect(settings.load()).toEqual({ kind: 'ready', channel: 'nightly', unlocked: true, configVersion: '1' })

    settings.save('stable')
    const raw = readFileSync(settings.path, 'utf8')
    expect(raw.endsWith('\n')).toBe(true)
    expect(JSON.parse(raw)).toEqual({
      version: DESKTOP_SETTINGS_VERSION,
      updates: { channel: 'stable', extra: true },
      other: 4,
    })
    expect(settings.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked: true, configVersion: '1' })
  })

  it('uses the default channel for a versioned document without a channel', () => {
    const { root, settings } = fixture('stable')
    mkdirSync(join(root, 'desktop'), { recursive: true })
    writeFileSync(settings.path, JSON.stringify({ version: DESKTOP_SETTINGS_VERSION }))
    expect(settings.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked: true, configVersion: '1' })
  })

  it('reports invalid documents with their path and leaves them untouched', () => {
    const { root, settings } = fixture()
    mkdirSync(join(root, 'desktop'), { recursive: true })
    for (const raw of [
      '',
      '{',
      'null',
      '[]',
      '{"version":"2"}',
      '{"updates":null}',
      '{"updates":{"channel":"beta"}}',
    ]) {
      writeFileSync(settings.path, raw)
      const result = settings.load()
      expect(result.kind).toBe('error')
      if (result.kind === 'error') {
        expect(result.error).toBeInstanceOf(DesktopSettingsFileError)
        expect(result.error.kind).toBe('invalid')
        expect(result.error.path).toBe(settings.path)
      }
      expect(readFileSync(settings.path, 'utf8')).toBe(raw)
    }
  })

  it('creates the desktop directory on save and rewrites corrupt documents', () => {
    const { settings } = fixture()
    settings.save('nightly')
    expect(JSON.parse(readFileSync(settings.path, 'utf8'))).toEqual({
      version: DESKTOP_SETTINGS_VERSION,
      updates: { channel: 'nightly' },
    })
    writeFileSync(settings.path, '{corrupt')
    settings.save('stable')
    expect(JSON.parse(readFileSync(settings.path, 'utf8'))).toEqual({
      version: DESKTOP_SETTINGS_VERSION,
      updates: { channel: 'stable' },
    })
  })
})
