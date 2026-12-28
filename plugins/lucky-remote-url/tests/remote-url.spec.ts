// Self-check for the remote-url adapter's dsh 0.4 service wiring: the cookie
// verifier lives under dsh's colon-namespaced `connection:authentication` key,
// and the published remoteUrl service answers authentication through it.
import assert from 'node:assert/strict'
import { test } from 'vitest'

const { Context } = await import('@deepseek-ai/cordis')
const plugin = await import('@lucky/dsh-remote-url')

interface RemoteUrlFace {
  isAuthenticated(request: { headers: Record<string, string> }): boolean
}

void test('injects dsh 0.4 connection:authentication and verifies requests through it', () => {
  assert.ok(plugin.inject.includes('connection:authentication'))
  assert.equal((plugin.inject as readonly string[]).includes('connection.authentication'), false)

  const seen: unknown[] = []
  const ctx = new Context()
  ctx.provide('webServer', {
    getOrigin: () => 'http://127.0.0.1:3080',
    port: 3080,
    host: '127.0.0.1',
    protocol: 'http:',
  } as never)
  ctx.provide('connection:authentication', {
    authenticate(request: unknown) {
      seen.push(request)
      return { peer: { principal: { kind: 'owner' } } }
    },
  } as never)

  plugin.apply(ctx)
  const service = ctx.get('remoteUrl') as RemoteUrlFace | undefined
  assert.ok(service)
  assert.equal(service.isAuthenticated({ headers: { cookie: 'lucky=session' } }), true)
  assert.deepEqual(seen, [{ headers: { cookie: 'lucky=session' } }])
})
