// Self-check for the usage-script executor (cc-switch `usage_script.rs`).
//
//
// The interesting half is the sandbox: a script reaches the network only through
// a request the host sends, so these drive a real local server and assert both
// the happy path and the guards (same-origin, HTTPS, runaway CPU).
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  buildScriptWithVars,
  executeUsageScript,
  isLoopbackHost,
  validateBaseUrl,
  validateRequestUrl,
  validateUsageResult,
} from '@lucky/providers/usage-script.js'

/** A local endpoint the scripts can legally reach (loopback is HTTPS-exempt). */
function startServer(body: string, status = 200): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server: Server = createServer((_req, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(body)
    })
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>(resolve => server.close(() => { resolve() })),
      })
    })
  })
}

void test('template variables are substituted host-side', () => {
  const out = buildScriptWithVars('{{baseUrl}}/x?k={{apiKey}}&t={{accessToken}}&u={{userId}}', {
    baseUrl: 'https://a.example',
    apiKey: 'sk-1',
    accessToken: 'at-2',
    userId: 'u-3',
  })
  assert.equal(out, 'https://a.example/x?k=sk-1&t=at-2&u=u-3')
})

void test('missing credentials follow the shared template missing policy', () => {
  const out = buildScriptWithVars('{{baseUrl}}/x?k={{apiKey}}&t={{accessToken}}&u={{ userId }}', {})
  assert.equal(out, '/x?k=&t={{accessToken}}&u={{ userId }}')
  assert.equal(buildScriptWithVars('{{ accessToken }}', { accessToken: '' }), '')
})

void test('usage scripts use the shared escapes and reject malformed placeholders', () => {
  assert.equal(
    buildScriptWithVars('const r=/\\{{baseUrl}}/; "{{apiKey}}"', { apiKey: 'k', baseUrl: 'b' }),
    'const r=/{{baseUrl}}/; "k"',
  )
  assert.throws(() => buildScriptWithVars('{{baseUrl', {}), /Unclosed/u)
  assert.throws(() => buildScriptWithVars('{{bad name}}', {}), /Invalid/u)
})

void test('loopback detection covers localhost and both loopback families', () => {
  assert.equal(isLoopbackHost(new URL('http://localhost:1')), true)
  assert.equal(isLoopbackHost(new URL('http://127.0.0.1:1')), true)
  assert.equal(isLoopbackHost(new URL('http://[::1]:1')), true)
  assert.equal(isLoopbackHost(new URL('https://api.example.com')), false)
  // The classic bypass: a hostname that merely starts with the loopback label.
  assert.equal(isLoopbackHost(new URL('http://127.0.0.1.evil.com')), false)
})

void test('base_url requires HTTPS, loopback excepted', () => {
  assert.throws(() => { validateBaseUrl('http://api.example.com') }, /HTTPS/)
  assert.throws(() => { validateBaseUrl('http://127.0.0.1.evil.com/api') }, /HTTPS/)
  assert.doesNotThrow(() => { validateBaseUrl('https://api.example.com') })
  assert.doesNotThrow(() => { validateBaseUrl('http://127.0.0.1:11434') })
  assert.throws(() => { validateBaseUrl('') }, /不能为空/)
})

void test('the request must stay same-origin with the base URL', () => {
  assert.throws(
    () => { validateRequestUrl('https://evil.example/x', 'https://api.example.com', false) },
    /不匹配/,
  )
  assert.throws(
    () => { validateRequestUrl('https://api.example.com:8443/x', 'https://api.example.com', false) },
    /端口/,
  )
  assert.doesNotThrow(() => { validateRequestUrl('https://api.example.com/x', 'https://api.example.com', false) })
  // A custom template is allowed to point anywhere.
  assert.doesNotThrow(() => { validateRequestUrl('https://elsewhere.example/x', 'https://api.example.com', true) })
})

void test('usage result shape is validated', () => {
  assert.doesNotThrow(() => { validateUsageResult({ used: 1, total: 2, unit: '%' }) })
  assert.doesNotThrow(() => { validateUsageResult([{ remaining: 0 }]) })
  assert.throws(() => { validateUsageResult([]) }, /不能为空/)
  assert.throws(() => { validateUsageResult({ used: '1' }) }, /used/)
  assert.throws(() => { validateUsageResult('nope') }, /对象/)
  assert.throws(() => { validateUsageResult([{ used: 1 }, { total: 'x' }]) }, /索引\[1\]/)
})

void test('a script builds the request and the extractor runs on the response', async () => {
  const server = await startServer(JSON.stringify({ used: 3, total: 9 }))
  try {
    const code = `({
      request: { url: "{{baseUrl}}/usage?key={{apiKey}}", method: "GET" },
      extractor: function (response) {
        return { used: response.used, total: response.total, remaining: response.total - response.used, unit: "%" };
      }
    })`
    const result = await executeUsageScript(code, { baseUrl: server.url, apiKey: 'k' }, 10, false)
    assert.deepEqual(result, { used: 3, total: 9, remaining: 6, unit: '%' })
  } finally {
    await server.close()
  }
})

void test('a non-2xx response fails with a body preview', async () => {
  const server = await startServer('{"error":"nope"}', 403)
  try {
    const code = '({ request: { url: "{{baseUrl}}/usage", method: "GET" }, extractor: () => ({ used: 0 }) })'
    await assert.rejects(
      () => executeUsageScript(code, { baseUrl: server.url }, 10, false),
      /HTTP 403/,
    )
  } finally {
    await server.close()
  }
})

void test('a runaway script is killed instead of hanging the caller', async () => {
  const code = '({ request: { url: "{{baseUrl}}/usage", method: "GET" }, extractor: () => { while (true) {} } })'
  const server = await startServer('{}')
  try {
    await assert.rejects(
      () => executeUsageScript(code, { baseUrl: server.url }, 10, false),
      /超时|退出/,
    )
  } finally {
    await server.close()
  }
})

void test('a script with no request config is rejected before any send', async () => {
  await assert.rejects(() => executeUsageScript('({})', { baseUrl: 'http://127.0.0.1:1' }, 10, false), /request/)
})
