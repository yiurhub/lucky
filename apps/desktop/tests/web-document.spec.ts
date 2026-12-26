import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { faviconPath } from '@lucky/assets'

const electron = vi.hoisted(() => ({
  app: {
    isPackaged: false,
    getAppPath: () => 'C:/repo/apps/desktop',
    getPath: () => 'C:/repo/temp-user-data',
  },
  net: {
    fetch: vi.fn<(url: string, init?: { method?: string }) => Promise<Response>>(
      async () => new Response('served'),
    ),
  },
  protocol: {
    handle: vi.fn<(scheme: string, handler: (request: Request) => Promise<Response>) => void>(),
  },
}))

vi.mock('electron', () => electron)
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

const { appUrl, ownsDocument, registerAppProtocol, setRemoteBaseUrl } = await import('lucky-live2d/web-document.js')

beforeEach(() => {
  vi.stubEnv('ELECTRON_RENDERER_URL', '')
})

afterEach(() => {
  setRemoteBaseUrl(undefined)
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('desktop web document URLs', () => {
  it('builds the app-scheme document URL for index and dedicated entries', () => {
    expect(appUrl({})).toBe('lucky-app://app/')
    expect(appUrl({ window: 'console' })).toBe('lucky-app://app/?window=console')
    expect(appUrl({ window: 'ask' }, 'ask.html')).toBe('lucky-app://app/ask.html?window=ask')
  })

  it('uses the dev renderer URL when ELECTRON_RENDERER_URL is set', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173')
    expect(appUrl({ window: 'console' })).toBe('http://127.0.0.1:5173/?window=console')
    expect(appUrl({}, 'approval.html')).toBe('http://127.0.0.1:5173/approval.html')
  })

  it('routes every window to the remote base URL and resets back to local', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173')
    setRemoteBaseUrl('https://remote.example/')
    expect(appUrl({ window: 'console' })).toBe('https://remote.example/?window=console')
    expect(appUrl({}, 'ask.html')).toBe('https://remote.example/ask.html')
    setRemoteBaseUrl(undefined)
    expect(appUrl({ window: 'console' })).toBe('http://127.0.0.1:5173/?window=console')
  })
})

describe('ownsDocument', () => {
  it('scopes document ownership to the app scheme, dev server and remote origin', () => {
    expect(ownsDocument('lucky-app://app/index.html')).toBe(true)
    expect(ownsDocument('https://foreign.example/')).toBe(false)

    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173')
    expect(ownsDocument('http://127.0.0.1:5173/?window=console')).toBe(true)
    expect(ownsDocument('http://127.0.0.1:5173.evil.example/')).toBe(false)

    setRemoteBaseUrl('https://remote.example')
    expect(ownsDocument('https://remote.example/index.html')).toBe(true)
    expect(ownsDocument('https://remote.example.evil/index.html')).toBe(false)
  })
})

describe('registerAppProtocol', () => {
  it('serves app-scheme documents from the built web tree and rejects foreign hosts', async () => {
    registerAppProtocol()
    expect(electron.protocol.handle).toHaveBeenCalledOnce()
    const [scheme, handler] = electron.protocol.handle.mock.calls[0]!
    expect(scheme).toBe('lucky-app')

    const response = await handler(new Request('lucky-app://app/assets/app.js'))
    expect(await response.text()).toBe('served')
    const expectedRoot = resolve('C:/repo/apps/desktop', '..', 'web', 'dist')
    const [fileUrl, init] = electron.net.fetch.mock.calls[0]!
    expect(fileUrl).toBe(pathToFileURL(resolve(expectedRoot, 'assets/app.js')).toString())
    expect(init).toEqual({ method: 'GET' })

    const foreign = await handler(new Request('lucky-app://evil/index.html'))
    expect(foreign.status).toBe(404)
    expect(electron.net.fetch).toHaveBeenCalledOnce()
  })

  it('resolves the favicon through the shared assets package', async () => {
    registerAppProtocol()
    const [, handler] = electron.protocol.handle.mock.calls[0]!
    const response = await handler(new Request('lucky-app://app/favicon.ico'))
    expect(await response.text()).toBe('served')
    const [fileUrl] = electron.net.fetch.mock.calls[0]!
    expect(fileUrl).toBe(pathToFileURL(faviconPath).toString())
  })
})
