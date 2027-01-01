import { afterAll, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

vi.stubEnv('LUCKY_DESKTOP_UNSIGNED', '1')
vi.stubEnv('LUCKY_DESKTOP_TARGET_PLATFORM', 'win32')
vi.stubEnv('LUCKY_DESKTOP_TARGET_ARCH', 'x64')
vi.stubEnv('LUCKY_DESKTOP_BUILD_COMMIT', '')
vi.stubEnv('LUCKY_DESKTOP_BUILD_VERSION', '')

const { createElectronBuilderConfig } = await import('lucky-live2d/electron-builder.config.mjs')

afterAll(() => {
  vi.unstubAllEnvs()
})

describe('createElectronBuilderConfig', () => {
  it('builds the unsigned Windows NSIS configuration with no remote install variant', () => {
    const config = createElectronBuilderConfig({ LUCKY_DESKTOP_UNSIGNED: '1' }, 'win32', 'x64')
    expect(config.productName).toBe('Lucky')
    expect(config.electronVersion).toBe(String(createRequire(import.meta.url)('electron/package.json').version))
    expect(config.appId).toBe('com.lucky.desktop')
    expect(config.artifactName).toBe('lucky-${version}-${os}-${arch}.${ext}')
    expect(config.publish).toBeNull()
    expect(config.win).toMatchObject({ target: ['nsis'], forceCodeSigning: false })
    expect(config.nsis).toMatchObject({
      oneClick: false,
      perMachine: false,
      allowElevation: false,
      allowToChangeInstallationDirectory: false,
      differentialPackage: true,
    })
    expect(config.nsis.installerLanguages).toEqual(expect.arrayContaining(['en_US', 'zh_CN']))
    expect(config.extraMetadata).toMatchObject({ luckyDesktopUpdateChannel: 'nightly' })
    expect(config.files).toContain('lib/main.js')
    expect(config.files).toContain('lib/preload.cjs')
    expect(config.files).toContain('package.json')
    expect(config.extraResources).toContainEqual(expect.objectContaining({ to: 'backend' }))
    expect(config.extraResources).toContainEqual(expect.objectContaining({ to: 'runtime' }))
    expect(config.extraResources).toContainEqual(expect.objectContaining({ to: 'favicon.ico' }))
    expect(String(config.directories.output)).toContain('unsigned-artifacts')
    expect(JSON.stringify(config)).not.toMatch(/remote\.json|-[rR]emote/u)
  })

  it('embeds the configured update feed for signed builds', () => {
    const config = createElectronBuilderConfig({
      LUCKY_DESKTOP_UPDATE_CHANNEL: 'stable',
      DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com',
    }, 'win32', 'x64')
    expect(config.extraMetadata).toMatchObject({ luckyDesktopUpdateChannel: 'stable' })
    expect(config.publish).toEqual([{
      provider: 'generic',
      url: 'https://updates.example.com/lucky-desk/feeds/win-x64/',
      channel: 'stable',
    }])
    expect(JSON.stringify(config)).not.toMatch(/remote\.json|-[rR]emote/u)
  })

  it('embeds GitHub Releases as the update source when selected', () => {
    const nightly = createElectronBuilderConfig({
      LUCKY_DESKTOP_UPDATE_SOURCE: 'github',
      LUCKY_DESKTOP_UPDATE_GITHUB_REPO: 'owner/repo',
    }, 'win32', 'x64')
    expect(nightly.extraMetadata).toMatchObject({
      luckyDesktopUpdateChannel: 'nightly',
      luckyDesktopUpdateSource: 'github',
      luckyDesktopUpdateGithubRepo: 'owner/repo',
    })
    expect(nightly.publish).toEqual([{
      provider: 'github',
      owner: 'owner',
      repo: 'repo',
      releaseType: 'prerelease',
      channel: 'nightly',
    }])
    const stable = createElectronBuilderConfig({
      LUCKY_DESKTOP_UPDATE_SOURCE: 'github',
      LUCKY_DESKTOP_UPDATE_CHANNEL: 'stable',
    }, 'darwin', 'arm64')
    expect(stable.publish).toEqual([{
      provider: 'github',
      owner: 'yiurhub',
      repo: 'lucky',
      releaseType: 'release',
      channel: 'latest',
    }])
    expect(JSON.stringify(nightly)).not.toMatch(/DOWNLOAD_TEST_ORIGIN|remote\.json/u)
  })

  it('embeds multiple GitHub update sources with the first as publish target', () => {
    const config = createElectronBuilderConfig({
      LUCKY_DESKTOP_UPDATE_SOURCE: 'github',
      LUCKY_DESKTOP_UPDATE_GITHUB_REPOS: 'owner/a, owner/b owner/a',
    }, 'win32', 'x64')
    expect(config.extraMetadata).toMatchObject({
      luckyDesktopUpdateSource: 'github',
      luckyDesktopUpdateGithubRepo: 'owner/a',
      luckyDesktopUpdateGithubRepos: ['owner/a', 'owner/b'],
    })
    expect(config.publish).toEqual([{
      provider: 'github',
      owner: 'owner',
      repo: 'a',
      releaseType: 'prerelease',
      channel: 'nightly',
    }])
  })

  it('rejects invalid update sources and GitHub repository names', () => {
    expect(() => createElectronBuilderConfig({ LUCKY_DESKTOP_UNSIGNED: '1', LUCKY_DESKTOP_UPDATE_SOURCE: 'cos' }, 'win32', 'x64'))
      .toThrow('LUCKY_DESKTOP_UPDATE_SOURCE must be "default" or "github"')
    expect(() => createElectronBuilderConfig({ LUCKY_DESKTOP_UNSIGNED: '1', LUCKY_DESKTOP_UPDATE_GITHUB_REPO: 'invalid' }, 'win32', 'x64'))
      .toThrow('LUCKY_DESKTOP_UPDATE_GITHUB_REPO must be "owner/repo"')
    expect(() => createElectronBuilderConfig({ LUCKY_DESKTOP_UNSIGNED: '1', LUCKY_DESKTOP_UPDATE_GITHUB_REPOS: 'owner/a,invalid' }, 'win32', 'x64'))
      .toThrow('LUCKY_DESKTOP_UPDATE_GITHUB_REPOS must be "owner/repo"')
    expect(() => createElectronBuilderConfig({ LUCKY_DESKTOP_UNSIGNED: '1', LUCKY_DESKTOP_UPDATE_GITHUB_REPOS: ' , ' }, 'win32', 'x64'))
      .toThrow(/LUCKY_DESKTOP_UPDATE_GITHUB_REPOS/)
  })

  it('rejects invalid unsigned flags, non-Windows unsigned targets and a missing feed', () => {
    expect(() => createElectronBuilderConfig({ LUCKY_DESKTOP_UNSIGNED: '2' }, 'win32', 'x64'))
      .toThrow('LUCKY_DESKTOP_UNSIGNED must be 0 or 1')
    expect(() => createElectronBuilderConfig({ LUCKY_DESKTOP_UNSIGNED: '1' }, 'linux', 'x64'))
      .toThrow('unsigned builds require Windows')
    expect(() => createElectronBuilderConfig({}, 'win32', 'x64'))
      .toThrow(/DOWNLOAD_TEST_ORIGIN/)
  })
})
