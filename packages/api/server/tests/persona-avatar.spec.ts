// The persona avatar media route serves the seeded default persona PNG with
// its cache-busting contract, and rejects unknown or malformed persona ids.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test } from 'vitest'
import type { HttpContext } from '@lucky/api-server/http.js'

const home = mkdtempSync(join(tmpdir(), 'lucky-persona-avatar-'))
process.env.USERPROFILE = home
process.env.HOME = home

const { getPersona } = await import('@lucky/persona')
const { personaRoutes } = await import('@lucky/api-server/routes/org/persona.js')

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

type RouteReply = { status: number; headers: Record<string, string>; body: Buffer }

async function requestAvatar(id: string, query = ''): Promise<RouteReply> {
  const route = personaRoutes.find(r => r.path === '/media/personas/:id/avatar')
  assert.ok(route)
  let status = 0
  let headers: Record<string, string> = {}
  const chunks: Buffer[] = []
  const res = {
    writeHead(nextStatus: number, nextHeaders?: Record<string, string>): void {
      status = nextStatus
      headers = nextHeaders ?? {}
    },
    end(chunk?: Buffer | Uint8Array | string): void {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    },
  } as unknown as HttpContext['res']
  const url = new URL(`http://127.0.0.1/media/personas/${id}/avatar${query}`)
  const ctx: HttpContext = {
    req: {} as HttpContext['req'],
    res,
    url,
    pathname: url.pathname,
    params: { id },
    signal: new AbortController().signal,
  }
  await route.handler(ctx)
  return { status, headers, body: Buffer.concat(chunks) }
}

void test('serves the seeded default persona avatar with its cache headers', async () => {
  const persona = await getPersona('lucky')
  assert.ok(persona)
  const seeded = readFileSync(join(home, '.lucky', 'characters', 'lucky', 'avatar.png'))

  const versioned = await requestAvatar('lucky', '?v=123')
  assert.equal(versioned.status, 200)
  assert.equal(versioned.headers['Content-Type'], 'image/png')
  assert.equal(versioned.headers['Cache-Control'], 'private, max-age=31536000, immutable')
  assert.deepEqual(versioned.body, seeded)

  const bare = await requestAvatar('lucky')
  assert.equal(bare.status, 200)
  assert.equal(bare.headers['Cache-Control'], 'no-cache')
  assert.deepEqual(bare.body, seeded)
})

void test('rejects malformed ids and 404s missing avatars', async () => {
  const invalid = await requestAvatar('Bad%20Id')
  assert.equal(invalid.status, 400)
  const missing = await requestAvatar('nobody')
  assert.equal(missing.status, 404)
  assert.equal(missing.body.length, 0)
})
