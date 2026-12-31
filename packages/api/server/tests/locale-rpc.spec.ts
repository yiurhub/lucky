// The locale RPC surface delegates to the engine-neutral AgentLocaleService,
// validates language tags, announces switches on the bus and degrades to a
// null read when no engine locale setting is available.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentLocaleService } from '@lucky/agent-contract'

const h = vi.hoisted(() => ({
  ready: true,
  localeSync: undefined as AgentLocaleService | undefined,
}))

vi.mock('@lucky/agent-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/agent-runtime')>()
  return {
    ...actual,
    getAgentContext: async () => ({ localeSync: h.localeSync }),
    isAgentRuntimeReady: () => h.ready,
  }
})

const { dispatchRpc } = await import('@lucky/api-server/rpc/index.js')
const { bus } = await import('@lucky/events')

interface RpcAnswer {
  readonly body: {
    readonly result?: { readonly ok?: boolean; readonly value?: unknown; readonly error?: { readonly message?: string } }
  }
}

async function call(method: string, input: Record<string, unknown> = {}): Promise<RpcAnswer> {
  const response = await dispatchRpc(new Request(`http://127.0.0.1/api/${method.replace('.', '/')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rpcId: 'rpc', payload: { args: { input } } }),
  }))
  return { body: await response.json() as RpcAnswer['body'] }
}

afterEach(() => {
  h.ready = true
  h.localeSync = undefined
})

describe('locale RPC', () => {
  it('reads the engine locale and broadcasts accepted writes on the bus', async () => {
    const writes: string[] = []
    h.localeSync = {
      read: async () => 'zh',
      write: async (locale) => { writes.push(locale); return true },
    }
    const events: unknown[] = []
    const listener = (payload: unknown): void => { events.push(payload) }
    bus.on('locale:changed', listener)
    try {
      expect((await call('locale.get')).body.result).toEqual({ ok: true, value: { locale: 'zh' } })
      expect((await call('locale.set', { locale: 'en' })).body.result).toEqual({
        ok: true,
        value: { locale: 'en', synced: true },
      })
      expect(writes).toEqual(['en'])
      expect(events).toEqual([{ locale: 'en' }])
    } finally {
      bus.off('locale:changed', listener)
    }
  })

  it('rejects malformed locale tags before touching the engine', async () => {
    const writes: string[] = []
    h.localeSync = { read: async () => null, write: async (locale) => { writes.push(locale); return true } }
    const answer = await call('locale.set', { locale: 'not a locale!' })
    expect(answer.body.result).toMatchObject({ ok: false, error: { message: expect.stringContaining('BCP 47') } })
    expect(writes).toEqual([])
    expect((await call('locale.get')).body.result).toEqual({ ok: true, value: { locale: null } })
  })

  it('reads null without an engine and refuses writes', async () => {
    expect((await call('locale.get')).body.result).toEqual({ ok: true, value: { locale: null } })
    expect((await call('locale.set', { locale: 'en' })).body.result).toMatchObject({
      ok: false,
      error: { message: 'agent locale setting unavailable' },
    })
    h.ready = false
    h.localeSync = { read: async () => 'zh', write: async () => true }
    expect((await call('locale.get')).body.result).toEqual({ ok: true, value: { locale: null } })
  })
})
