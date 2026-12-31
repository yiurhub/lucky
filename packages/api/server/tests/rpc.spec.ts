// The provider-layer RPC wire: one body read, one JSON parse, one serialized
// answer envelope — identical for the Web Request path and the Node fast path.
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { test } from 'vitest'
import { dispatchRpc, handleRpcRequest } from '@lucky/api-server/rpc/index.js'
import type { HttpContext } from '@lucky/api-server/http.js'

const call = async (path: string, body: string): Promise<{ status: number; bytes: string }> => {
  let status = 0
  let headers: Record<string, string> = {}
  let bytes: Buffer = Buffer.alloc(0)
  const res = {
    writeHead(nextStatus: number, nextHeaders?: Record<string, string>): void {
      status = nextStatus
      headers = nextHeaders ?? {}
    },
    end(chunk?: Buffer): void {
      bytes = chunk ?? Buffer.alloc(0)
    },
  }
  const req = Readable.from([body]) as unknown as HttpContext['req']
  const ctx: HttpContext = {
    req,
    res: res as unknown as HttpContext['res'],
    url: new URL(`http://127.0.0.1${path}`),
    pathname: path,
    params: {},
    signal: new AbortController().signal,
  }
  await handleRpcRequest(ctx)
  assert.equal(headers['Content-Type'], 'application/json; charset=utf-8')
  assert.equal(headers['Content-Length'], String(bytes.length))
  return { status, bytes: bytes.toString('utf8') }
}

const web = async (path: string, body: string): Promise<{ status: number; bytes: string }> => {
  const response = await dispatchRpc(new Request(`http://127.0.0.1${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  }))
  return { status: response.status, bytes: await response.text() }
}

void test('success and error envelopes match on both entry paths', async () => {
  const okBody = JSON.stringify({ rpcId: 'rpc-ok', payload: { args: { input: {} } } })
  const ok = { status: 200, bytes: JSON.stringify({ type: 'server-response', rpcId: 'rpc-ok', result: { ok: true, value: { items: [] } } }) }
  assert.deepEqual(await call('/api/tray/menu', okBody), ok)
  assert.deepEqual(await web('/api/tray/menu', okBody), ok)

  const errBody = JSON.stringify({ rpcId: 'rpc-err', payload: { args: { input: { name: '' } } } })
  const err = {
    status: 200,
    bytes: JSON.stringify({
      type: 'server-response',
      rpcId: 'rpc-err',
      result: { ok: false, error: { code: 'gateway/internal', message: 'name required', details: {} } },
    }),
  }
  assert.deepEqual(await call('/api/pluginManager/setBundleEnabled', errBody), err)
  assert.deepEqual(await web('/api/pluginManager/setBundleEnabled', errBody), err)

  assert.deepEqual(await call('/api/nope/nope', okBody), { status: 404, bytes: '{"error":"not found"}' })
  assert.deepEqual(await web('/api/nope/nope', okBody), { status: 404, bytes: '{"error":"not found"}' })
})

void test('unparseable or shapeless input reads as an empty call', async () => {
  const expected = {
    status: 200,
    bytes: JSON.stringify({ type: 'server-response', rpcId: '', result: { ok: true, value: { items: [] } } }),
  }
  assert.deepEqual(await call('/api/tray/menu', '{not json'), expected)
  assert.deepEqual(await web('/api/tray/menu', '{not json'), expected)
  const arrayInput = JSON.stringify({ rpcId: 'rpc-array', payload: { args: { input: [1, 2] } } })
  assert.deepEqual(await call('/api/tray/menu', arrayInput), {
    status: 200,
    bytes: JSON.stringify({ type: 'server-response', rpcId: 'rpc-array', result: { ok: true, value: { items: [] } } }),
  })
})
