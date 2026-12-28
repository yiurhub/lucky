import assert from 'node:assert/strict'
import { beforeEach, describe, it, vi } from 'vitest'

const registryMock = vi.hoisted(() => ({
  search: vi.fn(),
  effectiveSources: vi.fn(),
  mcpCatalogDetail: vi.fn(),
  mcpOfficialDetail: vi.fn(),
}))

vi.mock('@lucky/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/registry')>()
  return { ...actual, ...registryMock }
})

const { handlers } = await import('@lucky/api-server/rpc/handlers.js')

const official = {
  id: 'mcp-official',
  kind: 'mcp' as const,
  name: 'MCP Registry · official',
  baseUrl: 'https://registry.modelcontextprotocol.io',
  builtin: true,
  adapter: 'official',
}
const catalog = {
  id: 'mcp-catalog',
  kind: 'mcp' as const,
  name: 'Built-in MCP catalog',
  baseUrl: '',
  builtin: true,
  adapter: 'catalog',
}

beforeEach(() => {
  registryMock.search.mockReset()
  registryMock.effectiveSources.mockReset()
  registryMock.mcpCatalogDetail.mockReset()
  registryMock.mcpOfficialDetail.mockReset()
})

describe('mcp.search handler', () => {
  it('returns structured per-source errors alongside partial results', async () => {
    const hit = {
      id: 'linear',
      identifier: 'catalog/linear',
      registryId: 'mcp-catalog',
      name: 'linear',
      source: 'https://linear.app/docs/mcp',
      trust: 'builtin' as const,
    }
    const error = {
      registryId: 'mcp-official',
      source: 'MCP Registry · official',
      message: 'MCP Registry · official: HTTP 503 Service Unavailable',
    }
    registryMock.search.mockResolvedValue({ results: [hit], errors: [error] })

    const result = await handlers['mcp.search']!({ q: '  linear  ' })

    assert.deepEqual(registryMock.search.mock.calls[0], ['mcp', 'linear'])
    assert.deepEqual(result, { results: [hit], errors: [error] })
    assert.equal('error' in (result as Record<string, unknown>), false)
  })

  it('does not search below 2 characters or above 100', async () => {
    assert.deepEqual(await handlers['mcp.search']!({ q: ' a ' }), { results: [], errors: [] })
    assert.deepEqual(await handlers['mcp.search']!({ q: 'x'.repeat(101) }), { results: [], errors: [] })
    assert.equal(registryMock.search.mock.calls.length, 0)
  })
})

describe('mcp.preview handler', () => {
  it('previews built-in catalog hits without calling the official registry', async () => {
    registryMock.effectiveSources.mockResolvedValue([official, catalog])
    registryMock.mcpCatalogDetail.mockReturnValue({
      name: 'linear',
      description: 'Linear issues',
      spec: { url: 'https://mcp.linear.app/mcp', auth: 'oauth' },
      transport: 'http',
      installCommand: 'https://mcp.linear.app/mcp',
    })

    const result = await handlers['mcp.preview']!({ id: 'linear', registryId: 'mcp-catalog' })

    assert.equal(registryMock.mcpOfficialDetail.mock.calls.length, 0)
    assert.deepEqual(result, {
      preview: {
        kind: 'mcp',
        id: 'linear',
        registryId: 'mcp-catalog',
        name: 'linear',
        description: 'Linear issues',
        spec: { url: 'https://mcp.linear.app/mcp', auth: 'oauth' },
        transport: 'http',
        installCommand: 'https://mcp.linear.app/mcp',
      },
    })
  })

  it('resolves preview routing by the source adapter, not only the built-in id', async () => {
    const customCatalog = { ...catalog, id: 'my-catalog', name: 'My catalog', builtin: false }
    registryMock.effectiveSources.mockResolvedValue([official, customCatalog])
    registryMock.mcpCatalogDetail.mockReturnValue({ name: 'linear', spec: { url: 'https://mcp.linear.app/mcp' } })

    const result = await handlers['mcp.preview']!({ id: 'linear', registryId: 'my-catalog' })

    assert.equal(registryMock.mcpOfficialDetail.mock.calls.length, 0)
    assert.equal((result as { preview: { registryId: string } }).preview.registryId, 'my-catalog')
  })

  it('maps official-registry hits through mcpOfficialDetail', async () => {
    registryMock.effectiveSources.mockResolvedValue([official, catalog])
    registryMock.mcpCatalogDetail.mockReturnValue(undefined)
    const detail = {
      name: 'io.github.acme/github-mcp',
      title: 'GitHub MCP',
      version: '2.0.0',
      spec: { url: 'https://mcp.example/http' },
      transport: 'http',
      installCommand: 'https://mcp.example/http',
    }
    registryMock.mcpOfficialDetail.mockResolvedValue(detail)

    const result = await handlers['mcp.preview']!({
      id: 'io.github.acme/github-mcp',
      registryId: 'mcp-official',
    })

    assert.deepEqual(registryMock.mcpOfficialDetail.mock.calls[0], [official, 'io.github.acme/github-mcp'])
    assert.deepEqual(result, {
      preview: { kind: 'mcp', id: 'io.github.acme/github-mcp', registryId: 'mcp-official', ...detail },
    })
  })

  it('rejects a missing catalog entry requested through mcp-catalog', async () => {
    registryMock.effectiveSources.mockResolvedValue([official, catalog])
    registryMock.mcpCatalogDetail.mockReturnValue(undefined)
    await assert.rejects(
      async () => { await handlers['mcp.preview']!({ id: 'nope', registryId: 'mcp-catalog' }) },
      /Not found/,
    )
  })
})
