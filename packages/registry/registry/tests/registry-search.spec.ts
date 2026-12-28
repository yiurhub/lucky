import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, vi } from 'vitest'
import type { RegistrySource } from '@lucky/registry'

// Never touch the real ~/.lucky/registries.json — every read behaves as an
// empty override file, so only the built-in MCP sources are effective.
vi.mock('node:fs/promises', () => ({
  stat: vi.fn().mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
}))

const { search, mcpCatalogDetail, mcpOfficialDetail } = await import('@lucky/registry')

const fetchMock = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  })
}

interface OfficialRowOpts {
  name: string
  title?: string
  description?: string
  version?: string
  latest?: boolean
  status?: string
  remote?: string
}

function officialRow(opts: OfficialRowOpts) {
  return {
    _meta: {
      'io.modelcontextprotocol.registry/official': {
        isLatest: opts.latest ?? true,
        status: opts.status ?? 'active',
      },
    },
    server: {
      name: opts.name,
      ...(opts.title ? { title: opts.title } : {}),
      description: opts.description ?? 'test server',
      version: opts.version ?? '1.0.0',
      ...(opts.remote ? { remotes: [{ type: 'streamable-http', url: opts.remote }] } : {}),
    },
  }
}

const officialSource: RegistrySource = {
  id: 'mcp-official',
  kind: 'mcp',
  name: 'MCP Registry · official',
  baseUrl: 'https://registry.example',
  builtin: true,
  adapter: 'official',
}

describe('registry MCP search', () => {
  it('pages official results with version=latest and filters/ranks/dedupes hits', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({
        servers: [
          officialRow({ name: 'io.github.acme/github-mcp', title: 'GitHub MCP', description: 'GitHub tools', version: '2.0.0', remote: 'https://latest.example/mcp' }),
          officialRow({ name: 'io.github.acme/github-old', title: 'GitHub Old', description: 'GitHub old tools', remote: 'https://old.example/mcp' }),
          officialRow({ name: 'io.github.acme/github-mcp', title: 'GitHub MCP', description: 'GitHub tools', version: '1.0.0', latest: false, remote: 'https://stale.example/mcp' }),
          // The API may match loosely elsewhere — local filtering must drop it.
          officialRow({ name: 'io.acme/weather', title: 'Weather', description: 'Forecast service', remote: 'https://weather.example/mcp' }),
        ],
        metadata: { count: 4, nextCursor: 'page-2' },
      }))
      .mockResolvedValueOnce(jsonResponse({
        servers: [
          officialRow({ name: 'io.github.acme/issues', title: 'Issues Hub', description: 'GitHub issues tracker', remote: 'https://issues.example/mcp' }),
          officialRow({ name: 'io.github.acme/github-mcp', title: 'GitHub MCP', description: 'GitHub tools', version: '2.0.0', remote: 'https://latest.example/mcp' }),
        ],
        metadata: { count: 2 },
      }))

    const out = await search('mcp', 'github')

    assert.equal(fetchMock.mock.calls.length, 2)
    const first = new URL(String(fetchMock.mock.calls[0]?.[0]))
    assert.equal(first.pathname, '/v0/servers')
    assert.equal(first.searchParams.get('limit'), '100')
    assert.equal(first.searchParams.get('search'), 'github')
    assert.equal(first.searchParams.get('version'), 'latest')
    assert.equal(first.searchParams.get('cursor'), null)
    const second = new URL(String(fetchMock.mock.calls[1]?.[0]))
    assert.equal(second.searchParams.get('cursor'), 'page-2')
    assert.equal(second.searchParams.get('search'), 'github')
    assert.equal(second.searchParams.get('version'), 'latest')

    assert.deepEqual(out.errors, [])
    assert.deepEqual(
      out.results.map(r => r.id).sort(),
      ['io.github.acme/github-mcp', 'io.github.acme/github-old', 'io.github.acme/issues'],
    )
    const latest = out.results.find(r => r.id === 'io.github.acme/github-mcp')
    assert.deepEqual(latest?.spec, { url: 'https://latest.example/mcp' })
    assert.equal(out.results.some(r => r.registryId === 'mcp-catalog'), false)
  })

  it('filters official results locally when a multi-token query only partly matches', async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      servers: [
        officialRow({ name: 'io.acme/issues', title: 'Issues', description: 'Issue tracker', remote: 'https://issues.example/mcp' }),
        officialRow({ name: 'io.github.acme/gh', title: 'GitHub', description: 'Issues and code', remote: 'https://gh.example/mcp' }),
      ],
      metadata: { count: 2 },
    }))

    const out = await search('mcp', 'github issues')

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]))
    assert.equal(url.searchParams.get('search'), 'github')
    assert.deepEqual(out.results.map(r => r.id), ['io.github.acme/gh'])
  })

  it('never calls the official API for 2-char queries and ranks catalog matches by name/description', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ servers: [], metadata: { count: 0 } }))

    const two = await search('mcp', 'li')
    assert.equal(fetchMock.mock.calls.length, 0)
    assert.deepEqual(two.results.map(r => r.id), ['linear'])

    const github = await search('mcp', 'github')
    assert.equal(github.results.length, 0)
    assert.equal(fetchMock.mock.calls.length, 1)

    const mcp = await search('mcp', 'mcp')
    assert.deepEqual(mcp.results.map(r => r.id), ['unreal-engine'])

    const multi = await search('mcp', 'linear issue')
    assert.equal(multi.results[0]?.id, 'linear')
    assert.equal(multi.results[0]?.registryId, 'mcp-catalog')
  })

  it('keeps usable source results and reports a partial source failure', async () => {
    fetchMock.mockResolvedValue(new Response('upstream down', { status: 503, statusText: 'Service Unavailable' }))

    const out = await search('mcp', 'linear')

    assert.deepEqual(out.results.map(r => r.id), ['linear'])
    assert.equal(out.errors.length, 1)
    const err = out.errors[0]
    assert.equal(err?.registryId, 'mcp-official')
    assert.equal(err?.source, 'MCP Registry · official')
    assert.match(err?.message ?? '', /HTTP 503/)
    assert.equal(err?.timeout, undefined)

    const none = await search('mcp', 'github')
    assert.deepEqual(none.results, [])
    assert.equal(none.errors.length, 1)
  })

  it('aborts and reports a per-source timeout instead of silently returning empty', async () => {
    vi.useFakeTimers()
    let fetchSignal: AbortSignal | undefined
    fetchMock.mockImplementation((_url, init) => {
      fetchSignal = init?.signal ?? undefined
      return new Promise<Response>(() => {})
    })

    const pending = search('mcp', 'linear')
    for (let i = 0; i < 10 && fetchMock.mock.calls.length === 0; i++) await Promise.resolve()
    assert.equal(fetchMock.mock.calls.length, 1)
    await vi.advanceTimersByTimeAsync(15_000)
    const out = await pending

    assert.deepEqual(out.results.map(r => r.id), ['linear'])
    assert.equal(out.errors.length, 1)
    assert.equal(out.errors[0]?.registryId, 'mcp-official')
    assert.equal(out.errors[0]?.timeout, true)
    assert.match(out.errors[0]?.message ?? '', /超时/)
    assert.equal(fetchSignal?.aborted, true)
  })
})

describe('MCP preview mapping', () => {
  it('maps a built-in catalog entry without network', () => {
    const detail = mcpCatalogDetail('linear')
    assert.ok(detail)
    assert.equal(detail.name, 'linear')
    assert.equal(detail.transport, 'http')
    assert.deepEqual(detail.spec, { url: 'https://mcp.linear.app/mcp', auth: 'oauth' })
    assert.equal(detail.installCommand, 'https://mcp.linear.app/mcp')
    assert.equal(detail.repositoryUrl, 'https://linear.app/docs/mcp')
    assert.equal(detail.auth, 'oauth')
  })

  it('maps an official latest-version detail onto the preview face', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      server: {
        name: 'io.github.acme/github-mcp',
        title: 'GitHub MCP',
        description: 'GitHub tools',
        version: '2.0.0',
        remotes: [{ type: 'streamable-http', url: 'https://mcp.example/http' }],
        packages: [{
          registryType: 'npm',
          identifier: '@acme/github-mcp',
          runtimeHint: 'npx',
          runtimeArguments: [{ value: '-y' }],
          transport: { type: 'stdio' },
        }],
        repository: { url: 'https://github.com/acme/mcp' },
        icons: [{ src: 'https://cdn.example/icon.png' }],
      },
    }))

    const detail = await mcpOfficialDetail(officialSource, 'io.github.acme/github-mcp')

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]))
    assert.equal(url.pathname, '/v0/servers/io.github.acme%2Fgithub-mcp/versions/latest')
    assert.deepEqual(detail.spec, { url: 'https://mcp.example/http' })
    assert.equal(detail.transport, 'http')
    assert.equal(detail.installCommand, 'https://mcp.example/http')
    assert.equal(detail.version, '2.0.0')
    assert.equal(detail.repositoryUrl, 'https://github.com/acme/mcp')
    assert.equal(detail.icon, 'https://cdn.example/icon.png')
    assert.equal(detail.packages?.length, 1)
  })

  it('skips sse-only remotes and derives a stdio spec from the package runner', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      server: {
        name: 'io.acme/fs',
        description: 'Filesystem server',
        version: '1.0.0',
        remotes: [{ type: 'sse', url: 'https://sse.example/mcp' }],
        packages: [{
          registryType: 'npm',
          identifier: '@acme/fs-mcp',
          runtimeArguments: [{ value: '-y' }],
          transport: { type: 'stdio' },
        }],
      },
    }))

    const detail = await mcpOfficialDetail(officialSource, 'io.acme/fs')

    assert.deepEqual(detail.spec, { command: 'npx', args: ['-y', '@acme/fs-mcp'] })
    assert.equal(detail.transport, 'stdio')
    assert.equal(detail.installCommand, 'npx -y @acme/fs-mcp')
  })
})
