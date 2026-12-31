// Update detection and replacement: local vs upstream bundle digests, missing
// origin, install origin recording and the store seam call. Network fetch is
// mocked through the skills.sh download endpoint.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, test, vi } from 'vitest'

const tempHome = mkdtempSync(join(tmpdir(), 'lucky-skill-update-'))
const previousEnv = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
process.env.USERPROFILE = tempHome
process.env.HOME = tempHome
const skillRoot = join(tempHome, '.lucky', 'skills')

const { checkSkillUpdate, deriveSkillOrigin, downloadHub, install, searchHub, skillDirDigest, skillBundleDigest, updateSkill } = await import('@lucky/skill')

type File = { path: string; contents: string }

function abortError(): Error {
  return Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })
}

function mockHub(files: File[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (url: string) => {
    if (String(url).includes('/api/download/')) {
      return new Response(JSON.stringify({ files }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('not found', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function writeSkill(name: string, files: File[]): string {
  const dir = join(skillRoot, name)
  mkdirSync(dir, { recursive: true })
  for (const f of files) {
    const target = join(dir, f.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, f.contents)
  }
  return dir
}

const ORIGIN = { id: 'anthropics/skills/pdf', registryId: 'skills.sh' }
const BASE: File[] = [
  { path: 'SKILL.md', contents: '---\nname: pdf\ndescription: PDF skill\n---\n\n# Body\n' },
  { path: 'references/a.md', contents: 'ref a' },
]

afterEach(() => {
  vi.unstubAllGlobals()
})

afterAll(() => {
  if (previousEnv.USERPROFILE === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = previousEnv.USERPROFILE
  if (previousEnv.HOME === undefined) delete process.env.HOME
  else process.env.HOME = previousEnv.HOME
  try {
    rmSync(tempHome, { recursive: true, force: true })
  } catch {
    /* disposable */
  }
})

void test('a skill without a recorded origin reports no update and makes no fetch', async () => {
  const dir = writeSkill('handmade', BASE)
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  assert.deepEqual(await checkSkillUpdate({ name: 'handmade', path: dir }), { updateAvailable: false })
  assert.equal(fetchMock.mock.calls.length, 0)
})

void test('same content reports no update, changed content reports an update', async () => {
  const dir = writeSkill('pdf', BASE)
  mockHub(BASE)
  const row = { name: 'pdf', path: dir, upstream: ORIGIN }
  assert.equal((await checkSkillUpdate(row)).updateAvailable, false)

  // The local enabled toggle rewrites SKILL.md frontmatter — not upstream drift.
  writeFileSync(
    join(dir, 'SKILL.md'),
    '---\nname: pdf\ndescription: PDF skill\ndisable-model-invocation: true\n---\n\n# Body\n',
  )
  assert.equal((await checkSkillUpdate(row)).updateAvailable, false)

  mockHub([
    { path: 'SKILL.md', contents: '---\nname: pdf\ndescription: PDF skill\n---\n\n# Body v2\n' },
    { path: 'references/a.md', contents: 'ref a' },
  ])
  assert.equal((await checkSkillUpdate(row)).updateAvailable, true)
})

void test('digest catches added and removed bundle files', async () => {
  const dir = writeSkill('digest', BASE)
  const base = skillBundleDigest(BASE)
  assert.equal(await skillDirDigest(dir), base)
  writeFileSync(join(dir, 'references/b.md'), 'extra')
  assert.equal(await skillDirDigest(dir), skillBundleDigest([...BASE, { path: 'references/b.md', contents: 'extra' }]))
  writeFileSync(join(dir, '.skill-source.json'), '{"source":"x"}')
  assert.equal(await skillDirDigest(dir), skillBundleDigest([...BASE, { path: 'references/b.md', contents: 'extra' }]))
})

void test('updateSkill re-fetches the origin and replaces through the store seam', async () => {
  const changed: File[] = [
    { path: 'SKILL.md', contents: '---\nname: pdf\ndescription: PDF skill\n---\n\n# Body v2\n' },
    { path: 'references/a.md', contents: 'ref a' },
  ]
  mockHub(changed)
  const calls: unknown[][] = []
  const store = {
    list: async () => [],
    get: async () => undefined,
    install: async () => {},
    update: async (...args: unknown[]) => { calls.push(args) },
    remove: async () => {},
    setEnabled: async () => {},
  }
  const result = await updateSkill('pdf', ORIGIN, store)
  assert.deepEqual(result, { ok: true, name: 'pdf' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.[0], 'pdf')
  assert.deepEqual(calls[0]?.[1], changed)
  assert.equal(calls[0]?.[2], 'anthropics/skills')
  assert.deepEqual(calls[0]?.[3], ORIGIN)
})

void test('updateSkill fails loud when the store cannot update', async () => {
  const store = {
    list: async () => [],
    get: async () => undefined,
    install: async () => {},
    remove: async () => {},
    setEnabled: async () => {},
  }
  const result = await updateSkill('pdf', ORIGIN, store)
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /does not support updates/)
})

void test('install records the hub id and registry id in the store origin', async () => {
  mockHub(BASE)
  const installs: unknown[][] = []
  const store = {
    list: async () => [],
    get: async () => undefined,
    install: async (...args: unknown[]) => { installs.push(args) },
    remove: async () => {},
    setEnabled: async () => {},
  }
  const result = await install('anthropics/skills/freshdoc', 'skills.sh', store)
  assert.deepEqual(result, { ok: true, name: 'freshdoc' })
  assert.equal(installs.length, 1)
  assert.equal(installs[0]?.[0], 'freshdoc')
  assert.deepEqual(installs[0]?.[3], { id: 'anthropics/skills/freshdoc', registryId: 'skills.sh' })
})

void test('deriveSkillOrigin synthesizes owner/repo + name and rejects non-hub sources', () => {
  assert.deepEqual(deriveSkillOrigin('anthropics/skills', 'pdf'), { id: 'anthropics/skills/pdf' })
  assert.equal(deriveSkillOrigin('https://github.com/anthropics/skills', 'pdf'), undefined)
  assert.equal(deriveSkillOrigin('anthropics/skills/nested', 'pdf'), undefined)
  assert.equal(deriveSkillOrigin('local', 'pdf'), undefined)
  assert.equal(deriveSkillOrigin('owner/..', 'pdf'), undefined)
  assert.equal(deriveSkillOrigin('anthropics/skills', '../escape'), undefined)
  assert.equal(deriveSkillOrigin(undefined, 'pdf'), undefined)
})

void test('legacy row with only source derives the upstream id and checks skills.sh', async () => {
  const dir = writeSkill('legacy-pdf', BASE)
  const fetchMock = mockHub(BASE)
  const row = { name: 'legacy-pdf', path: dir, source: 'anthropics/skills' }
  assert.equal((await checkSkillUpdate(row)).updateAvailable, false)
  assert.match(String(fetchMock.mock.calls[0]?.[0]), /\/api\/download\/anthropics\/skills\/legacy-pdf$/)

  mockHub([{ path: 'SKILL.md', contents: '---\nname: legacy-pdf\ndescription: PDF skill\n---\n\n# Body v2\n' }])
  assert.equal((await checkSkillUpdate(row)).updateAvailable, true)

  const noFetch = vi.fn()
  vi.stubGlobal('fetch', noFetch)
  assert.equal((await checkSkillUpdate({ name: 'x', path: dir, source: 'https://example.test/a/b' })).updateAvailable, false)
  assert.equal(noFetch.mock.calls.length, 0)
})

void test('download retries once on an abort and succeeds on the second attempt', async () => {
  const fetchMock = vi.fn()
    .mockRejectedValueOnce(abortError())
    .mockResolvedValueOnce(new Response(JSON.stringify({ files: BASE }), { status: 200, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', fetchMock)
  const files = await downloadHub('anthropics/skills/xlsx', 'https://skills.sh')
  assert.deepEqual(files, BASE)
  assert.equal(fetchMock.mock.calls.length, 2)
})

void test('persistent abort fails after one retry and reports a download error', async () => {
  const fetchMock = vi.fn().mockRejectedValue(abortError())
  vi.stubGlobal('fetch', fetchMock)
  const dir = writeSkill('aborted', BASE)
  const result = await checkSkillUpdate({
    name: 'aborted',
    path: dir,
    upstream: { id: 'anthropics/skills/aborted', registryId: 'skills.sh' },
  })
  assert.equal(result.updateAvailable, false)
  assert.match(result.error ?? '', /download failed: This operation was aborted/)
  assert.equal(fetchMock.mock.calls.length, 2)
})

void test('search timeout is 30s and download timeout is 120s', async () => {
  vi.useFakeTimers()
  try {
    const makeFetch = (counter: { calls: number }, payload: () => unknown) => vi.fn((_url: unknown, init?: RequestInit) => {
      counter.calls += 1
      if (counter.calls > 1) {
        return Promise.resolve(new Response(JSON.stringify(payload()), { status: 200, headers: { 'content-type': 'application/json' } }))
      }
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        const onAbort = (): void => { reject(abortError()) }
        if (signal?.aborted) onAbort()
        else signal?.addEventListener('abort', onAbort, { once: true })
      })
    })

    const download = { calls: 0 }
    vi.stubGlobal('fetch', makeFetch(download, () => ({ files: BASE })))
    const pending = downloadHub('anthropics/skills/big', 'https://skills.sh')
    await vi.advanceTimersByTimeAsync(30_000)
    assert.equal(download.calls, 1)
    await vi.advanceTimersByTimeAsync(89_999)
    assert.equal(download.calls, 1)
    await vi.advanceTimersByTimeAsync(1)
    assert.equal(download.calls, 2)
    assert.deepEqual(await pending, BASE)

    const search = { calls: 0 }
    vi.stubGlobal('fetch', makeFetch(search, () => ({ skills: [] })))
    const searching = searchHub('pdf', 'https://skills.sh')
    await vi.advanceTimersByTimeAsync(29_999)
    assert.equal(search.calls, 1)
    await vi.advanceTimersByTimeAsync(1)
    assert.equal(search.calls, 2)
    assert.deepEqual(await searching, [])
  } finally {
    vi.useRealTimers()
  }
})
