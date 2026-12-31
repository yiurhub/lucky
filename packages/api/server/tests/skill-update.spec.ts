// skillStore.checkUpdates / updateSkill handlers: origin-gated update checks,
// TTL cache + force refresh, cache invalidation after update, read-only and
// origin-less refusals. The source adapter is stubbed; the digest comparison
// runs against real files in a temp directory.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeEach, describe, it, vi } from 'vitest'

type File = { path: string; contents: string }
type Row = {
  name: string
  description: string
  source: string
  provider: string
  origin: string
  path: string
  enabled: boolean
  managed: boolean
  installedAt: number
  upstream?: { id: string; registryId?: string }
}

const agentMock = vi.hoisted(() => ({
  store: undefined as unknown as Record<string, unknown>,
}))
vi.mock('@lucky/agent-runtime', () => ({
  isAgentRuntimeReady: () => true,
  getAgentContext: () => Promise.resolve({ skillStore: agentMock.store }),
}))

const registryMock = vi.hoisted(() => ({
  effectiveSources: vi.fn(),
  resolveSkillAdapter: vi.fn(),
}))
vi.mock('@lucky/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/registry')>()
  return { ...actual, ...registryMock }
})

const { handlers } = await import('@lucky/api-server/rpc/handlers.js')

const tempRoot = mkdtempSync(join(tmpdir(), 'lucky-skill-rpc-'))
const BASE: File[] = [
  { path: 'SKILL.md', contents: '---\nname: base\ndescription: Base\n---\n\n# Base\n' },
  { path: 'notes.md', contents: 'notes' },
]
let rows: Row[] = []
let bundleFiles: File[] = []
const adapterFetch = vi.fn(async () => ({ files: bundleFiles, source: 'anthropics/skills' }))
const updates: unknown[][] = []
const store = {
  list: async () => rows,
  get: async (name: string) => rows.find(r => r.name === name),
  install: async () => {},
  update: async (...args: unknown[]) => { updates.push(args) },
  remove: async () => {},
  setEnabled: async () => {},
}
agentMock.store = store

function writeSkill(name: string, files: File[]): string {
  const dir = join(tempRoot, name)
  mkdirSync(dir, { recursive: true })
  for (const f of files) {
    const target = join(dir, f.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, f.contents)
  }
  return dir
}

function row(name: string, dir: string, overrides: Partial<Row> = {}): Row {
  return {
    name,
    description: name,
    source: 'anthropics/skills',
    provider: 'lucky',
    origin: 'user',
    path: dir,
    enabled: true,
    managed: true,
    installedAt: 1,
    ...overrides,
  }
}

beforeEach(() => {
  rows = []
  bundleFiles = []
  updates.length = 0
  adapterFetch.mockClear()
  registryMock.effectiveSources.mockResolvedValue([
    { id: 'skills.sh', kind: 'skill', name: 'skills.sh', baseUrl: 'https://skills.sh', builtin: true, adapter: 'skillsh' },
  ])
  registryMock.resolveSkillAdapter.mockResolvedValue({ search: async () => [], fetch: adapterFetch })
})

afterAll(() => {
  try {
    rmSync(tempRoot, { recursive: true, force: true })
  } catch {
    /* disposable */
  }
})

describe('skillStore.checkUpdates handler', () => {
  it('reports no update for identical content, update on change, caching until forced', async () => {
    const dir = writeSkill('alpha', BASE)
    rows = [row('alpha', dir, { upstream: { id: 'anthropics/skills/alpha', registryId: 'skills.sh' } })]
    bundleFiles = BASE
    const first = await handlers['skillStore.checkUpdates']!({ names: ['alpha'] }) as {
      updates: Array<{ name: string; updateAvailable: boolean }>
    }
    assert.deepEqual(first, { updates: [{ name: 'alpha', updateAvailable: false }] })
    assert.equal(adapterFetch.mock.calls.length, 1)

    bundleFiles = [{ path: 'SKILL.md', contents: '---\nname: alpha\ndescription: Alpha\n---\n\n# Alpha v2\n' }]
    const cached = await handlers['skillStore.checkUpdates']!({ names: ['alpha'] }) as typeof first
    assert.equal(cached.updates[0]?.updateAvailable, false)
    assert.equal(adapterFetch.mock.calls.length, 1)

    const forced = await handlers['skillStore.checkUpdates']!({ names: ['alpha'], force: true }) as typeof first
    assert.equal(forced.updates[0]?.updateAvailable, true)
    assert.equal(adapterFetch.mock.calls.length, 2)
  })

  it('skips the network for origin-less rows and honours the names filter', async () => {
    const dir = writeSkill('handmade', BASE)
    rows = [row('handmade', dir, { source: 'local' })]
    const all = await handlers['skillStore.checkUpdates']!({}) as {
      updates: Array<{ name: string; updateAvailable: boolean }>
    }
    assert.deepEqual(all, { updates: [{ name: 'handmade', updateAvailable: false }] })
    assert.equal(adapterFetch.mock.calls.length, 0)

    const filtered = await handlers['skillStore.checkUpdates']!({ names: ['other'] }) as typeof all
    assert.deepEqual(filtered, { updates: [] })
  })

  it('derives upstream from a legacy owner/repo sidecar for listing, checking and update', async () => {
    const dir = writeSkill('legacy-pdf', BASE)
    rows = [row('legacy-pdf', dir, { source: 'anthropics/skills' })]
    const listed = await handlers['skillStore.listSkills']!({}) as {
      skills: Array<{ name: string; upstream?: { id: string; registryId?: string } }>
    }
    assert.deepEqual(listed.skills[0]?.upstream, { id: 'anthropics/skills/legacy-pdf' })

    bundleFiles = BASE
    const check = await handlers['skillStore.checkUpdates']!({ names: ['legacy-pdf'] }) as {
      updates: Array<{ name: string; updateAvailable: boolean }>
    }
    assert.deepEqual(check, { updates: [{ name: 'legacy-pdf', updateAvailable: false }] })
    assert.equal(adapterFetch.mock.calls.length, 1)

    bundleFiles = [{ path: 'SKILL.md', contents: '---\nname: legacy-pdf\ndescription: New\n---\n\n# New\n' }]
    const updated = await handlers['skillStore.updateSkill']!({ name: 'legacy-pdf' })
    assert.deepEqual(updated, { ok: true, name: 'legacy-pdf' })
    assert.equal(updates.length, 1)
    assert.deepEqual(updates[0]?.[3], { id: 'anthropics/skills/legacy-pdf' })
  })

  it('updates through the store seam and clears the cached check', async () => {
    const dir = writeSkill('delta', BASE)
    const origin = { id: 'anthropics/skills/delta', registryId: 'skills.sh' }
    rows = [row('delta', dir, { upstream: origin })]
    bundleFiles = BASE
    await handlers['skillStore.checkUpdates']!({ names: ['delta'] })
    assert.equal(adapterFetch.mock.calls.length, 1)

    bundleFiles = [{ path: 'SKILL.md', contents: '---\nname: delta\ndescription: Delta\n---\n\n# Delta v2\n' }]
    const result = await handlers['skillStore.updateSkill']!({ name: 'delta' })
    assert.deepEqual(result, { ok: true, name: 'delta' })
    assert.equal(updates.length, 1)
    assert.equal(updates[0]?.[0], 'delta')
    assert.deepEqual(updates[0]?.[1], bundleFiles)
    assert.equal(updates[0]?.[2], 'anthropics/skills')
    assert.deepEqual(updates[0]?.[3], origin)

    await handlers['skillStore.checkUpdates']!({ names: ['delta'] })
    assert.equal(adapterFetch.mock.calls.length, 3)
  })

  it('refuses update for read-only, origin-less and missing skills', async () => {
    const dir = writeSkill('native', BASE)
    rows = [row('native', dir, { managed: false }), row('local', dir, { source: 'local' })]
    await assert.rejects(() => handlers['skillStore.updateSkill']!({ name: 'native' }), /read-only/)
    await assert.rejects(() => handlers['skillStore.updateSkill']!({ name: 'local' }), /no recorded upstream/)
    await assert.rejects(() => handlers['skillStore.updateSkill']!({ name: 'missing' }), /not found/)
    assert.equal(updates.length, 0)
  })

  it('bounds update-check concurrency', async () => {
    const names = Array.from({ length: 7 }, (_, i) => `conc-${i}`)
    rows = names.map(name => row(name, writeSkill(name, BASE), {
      upstream: { id: `anthropics/skills/${name}`, registryId: 'skills.sh' },
    }))
    let inFlight = 0
    let maxInFlight = 0
    const pendingResolvers: Array<() => void> = []
    const limitedFetch = vi.fn(() => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      return new Promise<{ files: File[]; source: string }>((resolve) => {
        pendingResolvers.push(() => {
          inFlight -= 1
          resolve({ files: BASE, source: 'anthropics/skills' })
        })
      })
    })
    registryMock.resolveSkillAdapter.mockResolvedValue({ search: async () => [], fetch: limitedFetch })

    let settled = false
    const promise = handlers['skillStore.checkUpdates']!({ names }) as Promise<{
      updates: Array<{ name: string; updateAvailable: boolean }>
    }>
    void promise.then(() => { settled = true })
    for (let tick = 0; tick < 100 && !settled; tick++) {
      await new Promise(resolve => setTimeout(resolve, 0))
      assert.ok(maxInFlight <= 3)
      for (const resolve of pendingResolvers.splice(0)) resolve()
    }
    const result = await promise
    assert.equal(result.updates.length, 7)
    assert.equal(limitedFetch.mock.calls.length, 7)
    assert.ok(maxInFlight <= 3)
    assert.ok(maxInFlight >= 2)
  })
})
