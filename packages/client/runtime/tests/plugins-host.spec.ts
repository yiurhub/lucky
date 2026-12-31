// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bootClientPlugins, syncInstalledPlugins } from '@lucky/client-runtime/plugins/host.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('bootClientPlugins', () => {
  it('activates built-ins without waiting for the manifest and never loads the module table when none are installed', async () => {
    let applied = 0
    let modulesLoaded = 0
    let resolveManifest: ((value: unknown) => void) | undefined
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { resolveManifest = resolve })))

    const boot = bootClientPlugins(
      () => { modulesLoaded += 1; return Promise.resolve({}) },
      'tray',
      {
        plugins: [Promise.resolve({ name: 'test:builtin', apply: () => { applied += 1 } })],
        thirdParty: true,
        deferThirdParty: true,
      },
    )
    await boot
    expect(applied).toBe(1)
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(modulesLoaded).toBe(0)

    resolveManifest?.({ ok: true, json: async () => ({ plugins: [] }) })
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(modulesLoaded).toBe(0)
  })

  it('does not retry a failed manifest on a timer; an event-driven sync triggers the next attempt', async () => {
    let fetchCalls = 0
    let modulesLoaded = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      fetchCalls += 1
      if (fetchCalls === 1) throw new Error('connect ECONNREFUSED')
      return { ok: true, json: async () => ({ plugins: [] }) }
    }))

    await bootClientPlugins(
      () => { modulesLoaded += 1; return Promise.resolve({}) },
      'tray',
      {
        plugins: [Promise.resolve({ name: 'test:builtin', apply: () => undefined })],
        thirdParty: true,
        deferThirdParty: true,
      },
    )
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(fetchCalls).toBe(1)
    expect(modulesLoaded).toBe(0)

    await syncInstalledPlugins()
    expect(fetchCalls).toBe(2)
    expect(modulesLoaded).toBe(0)
  })

  it('keeps an awaited third-party boot pending until the manifest answers', async () => {
    let applied = 0
    let resolveManifest: ((value: unknown) => void) | undefined
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { resolveManifest = resolve })))

    let settled = false
    const boot = bootClientPlugins({}, 'plugin-window', {
      plugins: [Promise.resolve({ name: 'test:builtin', apply: () => { applied += 1 } })],
      thirdParty: true,
    }).then(() => { settled = true })
    await new Promise((resolve) => { setTimeout(resolve, 10) })
    expect(applied).toBe(1)
    expect(settled).toBe(false)

    resolveManifest?.({ ok: true, json: async () => ({ plugins: [] }) })
    await boot
    expect(settled).toBe(true)
  })
})
