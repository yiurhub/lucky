import { describe, expect, it } from 'vitest'
import {
  buildDesktopFeedHeaders,
  resolveDesktopFeedArch,
  resolveDesktopFeedPlatform,
} from 'lucky-live2d/updates/electron-updater/provider.js'

describe('desktop feed metadata headers', () => {
  it('sends the bundled dsh agent version with the Lucky client identity', () => {
    expect(buildDesktopFeedHeaders({
      configVersion: '1',
      channel: 'nightly',
      channelSource: 'explicit',
      clientVersion: '1.0.0',
      bundledDshVersion: '0.4.0-rc.1',
      platform: 'win32',
      arch: 'x64',
    }, 'device-1')).toEqual({
      'x-lucky-config-version': '1',
      'x-client-update-channel': 'nightly',
      'x-client-channel-source': 'explicit',
      'x-client-version': '1.0.0',
      'x-client-bundled-dsh-version': '0.4.0-rc.1',
      'x-client-platform': 'desktop-win',
      'x-client-arch': 'x64',
      'x-client-device-id': 'device-1',
    })
  })

  it('maps supported platforms and architectures and rejects unsupported ones', () => {
    expect(resolveDesktopFeedPlatform('darwin')).toBe('desktop-mac')
    expect(resolveDesktopFeedPlatform('win32')).toBe('desktop-win')
    expect(resolveDesktopFeedPlatform('linux')).toBe('desktop-linux')
    expect(() => resolveDesktopFeedPlatform('sunos' as NodeJS.Platform)).toThrow('unsupported feed platform')
    expect(resolveDesktopFeedArch('arm64')).toBe('arm64')
    expect(resolveDesktopFeedArch('x64')).toBe('x64')
    expect(() => resolveDesktopFeedArch('ia32')).toThrow('unsupported feed architecture')
  })
})
