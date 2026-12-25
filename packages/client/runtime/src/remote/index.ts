/** dsh's Client Remote stack, mounted lazily on the window kernel's first
 *  host-method call: the same Connection + Typert gateway client the dsh web
 *  app runs, talking directly to the embedded dsh host's `/api` (desktop:
 *  Electron's protocol carrier forwards `lucky-app://app/api/*` to the host;
 *  web: same-origin). No lucky server sits in between. */
import type { BackendEnvelope } from '@lucky/contracts/types.js'
import { getBackendUrl } from '@lucky/client-runtime/stores/client-settings.js'
import { remoteContext } from './context.js'

interface InvokeResult {
  readonly ok: boolean
  readonly value?: unknown
  readonly error?: { readonly message?: string; readonly code?: string }
}

interface ClientRemoteHandle {
  readonly [namespace: string]: unknown
}

let mount: ClientRemoteHandle | null = null
let installing: Promise<ClientRemoteHandle> | null = null

async function ensureRemote(): Promise<ClientRemoteHandle> {
  if (mount !== null) return mount
  installing ??= (async () => {
    const ctx = remoteContext()
    if (ctx === null) throw new Error('lucky remote context is not bound')
    const [{ installConnection }, { apply: applyTypert }, { apply: applyGateway }, { createRemoteInfo }] =
      await Promise.all([
        import('@deepseek-ai/dsh-client-connection/client'),
        import('@deepseek-ai/dsh-typert-registry/client'),
        import('@deepseek-ai/dsh-api-gateway/client'),
        import('@lucky/agent-contract/remote.js'),
      ])
    // dsh's own Client Remote carrier: unary calls use its HTTP `/api` wire.
    const base = await getBackendUrl()
    const origin = base.endsWith('/') ? base : `${base}/`
    const fetchRpc = (input: string | URL, init: RequestInit): Promise<Response> =>
      fetch(new URL(String(input), origin), init)
    const streamOpen = (): AsyncIterable<unknown> => {
      throw new Error('remote streams are not enabled')
    }
    installConnection(ctx, {
      interactions: 'none',
      transport: {
        fetch: fetchRpc,
        openStream: streamOpen as never,
        streamBaseUrl: document.baseURI,
      },
      location,
    })
    applyTypert(ctx)
    applyGateway(ctx)
    const remote = ctx.get('remote') as { $mount(contribution: unknown): Promise<unknown> } | undefined
    if (remote === undefined) throw new Error('dsh remote service did not install')
    await remote.$mount(createRemoteInfo())
    mount = remote as unknown as ClientRemoteHandle
    return mount
  })()
  try {
    return await installing
  } catch (e) {
    installing = null
    throw e
  }
}

/** Call one host service method directly through dsh's Typert Remote wire. */
export async function invoke<T = unknown>(
  endpoint: string,
  input: Record<string, unknown> = {},
): Promise<T> {
  const dot = endpoint.indexOf('.')
  if (dot <= 0) throw new Error(`invalid remote endpoint: ${endpoint}`)
  const namespace = endpoint.slice(0, dot)
  const method = endpoint.slice(dot + 1)
  const remote = mount ?? await ensureRemote()
  const ns = remote[namespace] as Record<string, unknown> | undefined
  const fn = ns?.[method]
  if (typeof fn !== 'function') throw new Error(`remote method unavailable: ${endpoint}`)
  const result = await (fn as (input: Record<string, unknown>) => Promise<InvokeResult>).call(ns, input)
  if (result === null || typeof result !== 'object') throw new Error(`remote call failed: ${endpoint}`)
  if (!result.ok) throw new Error(result.error?.message ?? `remote call failed: ${endpoint}`)
  return result.value as T
}

/** Read path: any failure reads as null. */
export async function invokeOrNull<T>(endpoint: string, input: Record<string, unknown> = {}): Promise<T | null> {
  try {
    return await invoke<T>(endpoint, input)
  } catch {
    return null
  }
}

/** Write path folded into the client's envelope shape. */
export async function invokeEnvelope<T>(endpoint: string, input: Record<string, unknown> = {}): Promise<BackendEnvelope<T>> {
  try {
    return { ok: true, data: await invoke<T>(endpoint, input) }
  } catch (e) {
    return { ok: false, status: 0, error: e instanceof Error ? e.message : String(e) }
  }
}
