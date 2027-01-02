import { describe, expect, it } from 'vitest'
import { resolveDesktopBuildVersion, validateDesktopBuildVersion } from 'lucky-live2d/desktop-build-version.js'

describe('desktop build version', () => {
  it('extends the server-feed nightly build with the test prerelease field', () => {
    expect(resolveDesktopBuildVersion({ LUCKY_DESKTOP_BUILD_VERSION: '1.0.0-test.20261230.1' }, '1.0.0'))
      .toBe('1.0.0-test.20261230.1')
    expect(() => validateDesktopBuildVersion('1.0.0-nightly.20261230.1', '1.0.0'))
      .toThrow('1.0.0-test.')
  })

  it('uses the nightly prerelease field for GitHub nightly builds', () => {
    expect(resolveDesktopBuildVersion({
      LUCKY_DESKTOP_UPDATE_SOURCE: 'github',
      LUCKY_DESKTOP_UPDATE_CHANNEL: 'nightly',
      LUCKY_DESKTOP_BUILD_VERSION: '1.0.0-nightly.20261230.1',
    }, '1.0.0')).toBe('1.0.0-nightly.20261230.1')
    expect(resolveDesktopBuildVersion({
      LUCKY_DESKTOP_UPDATE_SOURCE: 'github',
      LUCKY_DESKTOP_UPDATE_CHANNEL: 'stable',
      LUCKY_DESKTOP_BUILD_VERSION: '1.0.0-test.20261230.1',
    }, '1.0.0')).toBe('1.0.0-test.20261230.1')
  })

  it('extends a prerelease base with a dated sequence', () => {
    expect(validateDesktopBuildVersion('0.1.6-alpha.1.20260916.1', '0.1.6-alpha.1'))
      .toBe('0.1.6-alpha.1.20260916.1')
    expect(() => validateDesktopBuildVersion('0.1.6-alpha.1.20260230.1', '0.1.6-alpha.1'))
      .toThrow('must extend')
  })
})
