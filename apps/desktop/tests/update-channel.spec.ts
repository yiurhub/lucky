import { describe, expect, it } from 'vitest'
import type { AppUpdater } from 'electron-updater'
import { selectUpdateChannel } from 'lucky-live2d/updates/electron-updater/channel.js'

function updater(): AppUpdater {
  const state: {
    _channel: string | null
    readonly channel: string | null
    allowDowngrade: boolean
    allowPrerelease: boolean
  } = {
    _channel: null,
    get channel() { return state._channel },
    set channel(value: string | null) {
      if (state._channel !== null && typeof value !== 'string') throw new Error('ERR_UPDATER_INVALID_CHANNEL')
      state._channel = value
      state.allowDowngrade = true
    },
    allowDowngrade: true,
    allowPrerelease: false,
  }
  return state as object as AppUpdater
}

describe('selectUpdateChannel', () => {
  it('keeps the server feed channel with prereleases and no downgrades', () => {
    const target = updater()
    selectUpdateChannel(target, 'nightly')
    expect(target).toMatchObject({ channel: 'nightly', allowDowngrade: false, allowPrerelease: true })
    selectUpdateChannel(target, 'stable')
    expect(target).toMatchObject({ channel: 'stable', allowDowngrade: false, allowPrerelease: true })
  })

  it('maps GitHub stable to the latest release and nightly to the nightly prerelease channel', () => {
    const target = updater()
    selectUpdateChannel(target, 'stable', 'github')
    expect(target).toMatchObject({ channel: null, allowDowngrade: false, allowPrerelease: false })
    selectUpdateChannel(target, 'nightly', 'github')
    expect(target).toMatchObject({ channel: 'nightly', allowDowngrade: false, allowPrerelease: true })
    selectUpdateChannel(target, 'stable', 'github')
    expect(target).toMatchObject({ channel: null, allowDowngrade: false, allowPrerelease: false })
  })
})
