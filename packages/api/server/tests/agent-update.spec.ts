// The agentUpdate RPC surface: one prepare per release (concurrent callers
// join), progress pushed on the bus, and failures returned as error frames.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentUpdateProvider } from '@lucky/agent-contract'

const h = vi.hoisted(() => ({ provider: undefined as AgentUpdateProvider | undefined }))

vi.mock('@lucky/agent-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/agent-runtime')>()
  return { ...actual, getAgentUpdateProvider: () => h.provider }
})

const { dispatchRpc } = await import('@lucky/api-server/rpc/index.js')
const { bus } = await import('@lucky/events')
const { AGENT_UPDATE_PROGRESS_EVENT } = await import('@lucky/contracts/update.js')

interface RpcAnswer {
  readonly status: number
  readonly body: {
    readonly result?: { readonly ok?: boolean; readonly value?: unknown; readonly error?: { readonly message?: string } }
  }
}

async function call(method: string, input: Record<string, unknown>): Promise<RpcAnswer> {
  const response = await dispatchRpc(new Request(`http://127.0.0.1/api/${method.replace('.', '/')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rpcId: 'rpc', payload: { args: { input } } }),
  }))
  return { status: response.status, body: await response.json() as RpcAnswer['body'] }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

afterEach(() => {
  h.provider = undefined
  vi.restoreAllMocks()
})

describe('agentUpdate RPC', () => {
  it('joins concurrent prepares of one version and broadcasts progress on the bus', async () => {
    const gate = deferred<{ id: string; version: string; ready: boolean }>()
    type PrepareOptions = { onProgress?: (progress: { percent: number; done?: number; total?: number }) => void }
    const prepare = vi.fn(async (version: string, options?: PrepareOptions) => {
      options?.onProgress?.({ percent: 10, done: 1, total: 10 })
      await gate.promise
      options?.onProgress?.({ percent: 30, done: 3, total: 10 })
      await new Promise((resolve) => { setTimeout(resolve, 120) })
      options?.onProgress?.({ percent: 60, done: 6, total: 10 })
      options?.onProgress?.({ percent: 100, done: 10, total: 10 })
      return { id: 'dsh', version, ready: true }
    })
    h.provider = {
      info: () => ({ id: 'dsh', version: '1.0.0' }),
      check: async () => ({ id: 'dsh', currentVersion: '1.0.0', updatable: true }),
      prepare,
      apply: async version => ({ id: 'dsh', version, applied: true, restartRequired: true }),
    }
    const events: Array<{ percent?: number; version?: string }> = []
    const listener = (payload: unknown): void => { events.push(payload as { percent?: number; version?: string }) }
    bus.on(AGENT_UPDATE_PROGRESS_EVENT, listener)
    try {
      const first = call('agentUpdate.prepare', { version: '2.0.0' })
      const second = call('agentUpdate.prepare', { version: '2.0.0' })
      await vi.waitFor(() => { expect(prepare).toHaveBeenCalledTimes(1) })
      const other = await call('agentUpdate.prepare', { version: '3.0.0' })
      expect(other.body.result).toMatchObject({ ok: false, error: { message: expect.stringContaining('already being prepared') } })
      gate.resolve({ id: 'dsh', version: '2.0.0', ready: true })
      const [a, b] = await Promise.all([first, second])
      expect(a.body.result).toMatchObject({ ok: true, value: { id: 'dsh', version: '2.0.0', ready: true } })
      expect(b.body.result).toMatchObject({ ok: true, value: { id: 'dsh', version: '2.0.0', ready: true } })
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(events[0]).toMatchObject({ version: '2.0.0', percent: 10 })
      expect(events.at(-1)).toMatchObject({ version: '2.0.0', percent: 100 })
      expect(events.some(event => event.percent === 60)).toBe(true)
    } finally {
      bus.off(AGENT_UPDATE_PROGRESS_EVENT, listener)
    }
  })

  it('returns a failing prepare as an error and leaves the next prepare runnable', async () => {
    const prepare = vi.fn<AgentUpdateProvider['prepare']>()
      .mockRejectedValueOnce(new Error('registry failed'))
      .mockResolvedValueOnce({ id: 'dsh', version: '2.0.0', ready: true })
    h.provider = {
      info: () => ({ id: 'dsh', version: '1.0.0' }),
      check: async () => ({ id: 'dsh', currentVersion: '1.0.0', updatable: true }),
      prepare,
      apply: async version => ({ id: 'dsh', version, applied: true, restartRequired: true }),
    }
    const failed = await call('agentUpdate.prepare', { version: '2.0.0' })
    expect(failed.body.result).toMatchObject({ ok: false, error: { message: 'registry failed' } })
    const retried = await call('agentUpdate.prepare', { version: '2.0.0' })
    expect(retried.body.result).toMatchObject({ ok: true, value: { ready: true } })
    expect(prepare).toHaveBeenCalledTimes(2)
  })
})
