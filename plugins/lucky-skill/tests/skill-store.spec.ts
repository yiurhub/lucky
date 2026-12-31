// Skill store listing: directory metadata caching, registry change
// invalidation, install/remove/toggle metadata resets and the emitted
// fs/observed invalidation all stay wired.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, test } from 'vitest'

const tempHome = mkdtempSync(join(tmpdir(), 'lucky-skill-spec-'))
const previousEnv = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
process.env.USERPROFILE = tempHome
process.env.HOME = tempHome
const skillsRoot = resolve(join(tempHome, '.lucky', 'skills'))

interface Summary {
  name: string
  description: string
  source: string
  provider: string
  path: string
  resourceBase: { kind: 'directory'; path: string }
  invocation: { modelInvocable: boolean; userInvocable: boolean }
}
interface Row {
  name: string
  description: string
  source: string
  provider: string
  origin: string
  path?: string
  enabled: boolean
  managed: boolean
  installedAt: number
  upstream?: { id: string; registryId?: string }
  body: string
}

const dirFor = (name: string): string => join(skillsRoot, name)
const summaries: Summary[] = []
for (let i = 0; i < 4; i++) {
  const name = `skill-${i}`
  const dir = dirFor(name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: skill ${i}\n---\nbody ${i}\n`)
  if (i % 2 === 0) writeFileSync(join(dir, '.skill-source.json'), JSON.stringify({ source: `owner/${name}`, installedAt: 100 + i }))
  summaries.push({
    name,
    description: `skill ${i}`,
    source: 'lucky',
    provider: 'lucky',
    path: join(dir, 'SKILL.md'),
    resourceBase: { kind: 'directory', path: dir },
    invocation: { modelInvocable: true, userInvocable: true },
  })
}

const { Context } = await import('@deepseek-ai/cordis')
const plugin = await import('@lucky/dsh-skill')

const events: Array<{ event: string; args: unknown[] }> = []
const ctx = new Context() as unknown as {
  provide(name: string, value: unknown): void
  get(name: string): unknown
  emit(event: string, ...args: unknown[]): void
  on(event: string, cb: (...args: unknown[]) => void): () => void
  plugin(...args: unknown[]): unknown
}
const listed = (): Promise<Summary[]> => Promise.resolve(summaries)
ctx.provide('skills', {
  list: listed,
  get: (name: string) => {
    const hit = summaries.find(s => s.name === name)
    return Promise.resolve(hit === undefined ? undefined : { ...hit, content: 'body' })
  },
})
ctx.provide('agentPresets', {
  acquireScope: () => Promise.resolve({ key: {}, [Symbol.asyncDispose]: () => Promise.resolve() }),
})
ctx.plugin = () => undefined
ctx.on('fs/observed', (...args: unknown[]) => { events.push({ event: 'fs/observed', args }) })
await plugin.apply(ctx as never, {})
const store = ctx.get('skillStore') as {
  list(): Promise<Row[]>
  install(
    name: string,
    files: Array<{ path: string; contents: string }>,
    source?: string,
    origin?: { id: string; registryId?: string },
  ): Promise<void>
  update(
    name: string,
    files: Array<{ path: string; contents: string }>,
    source?: string,
    origin?: { id: string; registryId?: string },
  ): Promise<void>
  remove(name: string): Promise<void>
  setEnabled(name: string, enabled: boolean): Promise<void>
}
assert.ok(store)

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

void test('list resolves managed metadata and invalidates on skills/change', async () => {
  const first = await store.list()
  assert.equal(first.length, 4)
  assert.equal(first[0]?.managed, true)
  assert.equal(first[0]?.source, 'owner/skill-0')
  assert.equal(first[0]?.installedAt, 100)
  const second = await store.list()
  assert.equal(JSON.stringify(second), JSON.stringify(first))

  writeFileSync(join(dirFor('skill-0'), '.skill-source.json'), JSON.stringify({ source: 'changed/source', installedAt: 4242 }))
  ctx.emit('skills/change')
  const changed = await store.list()
  assert.equal(changed[0]?.source, 'changed/source')
  assert.equal(changed[0]?.installedAt, 4242)
})

void test('install, toggle and remove keep the catalog metadata in sync', async () => {
  await store.install('installed-skill', [
    { path: 'SKILL.md', contents: '---\nname: installed-skill\ndescription: installed\n---\nbody\n' },
  ], 'hub/owner')
  const dir = dirFor('installed-skill')
  summaries.push({
    name: 'installed-skill',
    description: 'installed',
    source: 'lucky',
    provider: 'lucky',
    path: join(dir, 'SKILL.md'),
    resourceBase: { kind: 'directory', path: dir },
    invocation: { modelInvocable: true, userInvocable: true },
  })
  const withInstalled = await store.list()
  const row = withInstalled.find(r => r.name === 'installed-skill')
  assert.ok(row)
  assert.equal(row.managed, true)
  assert.equal(row.source, 'hub/owner')
  assert.ok(row.installedAt > 0)

  events.length = 0
  await store.setEnabled('installed-skill', false)
  assert.ok(readFileSync(join(dir, 'SKILL.md'), 'utf-8').includes('disable-model-invocation: true'))
  const observed = events.find(e => e.event === 'fs/observed')
  assert.ok(observed)
  assert.equal((observed.args[0] as { targetKey: string }).targetKey, join(dir, 'SKILL.md'))

  await store.remove('installed-skill')
  assert.equal(existsSync(dir), false)
  summaries.splice(summaries.findIndex(s => s.name === 'installed-skill'), 1)
  const afterRemove = await store.list()
  assert.equal(afterRemove.some(r => r.name === 'installed-skill'), false)
})

void test('update swaps files and keeps enabled state, install time and origin', async () => {
  const origin = { id: 'anthropics/skills/pdf', registryId: 'skills.sh' }
  await store.install('pdf', [
    { path: 'SKILL.md', contents: '---\nname: pdf\ndescription: old\n---\nold body\n' },
    { path: 'references/old.md', contents: 'old' },
  ], 'anthropics/skills', origin)
  const dir = dirFor('pdf')
  summaries.push({
    name: 'pdf',
    description: 'old',
    source: 'lucky',
    provider: 'lucky',
    path: join(dir, 'SKILL.md'),
    resourceBase: { kind: 'directory', path: dir },
    invocation: { modelInvocable: true, userInvocable: true },
  })
  const installed = (await store.list()).find(r => r.name === 'pdf')
  assert.ok(installed)
  assert.deepEqual(installed.upstream, origin)
  const installedAt = installed.installedAt

  await store.setEnabled('pdf', false)
  events.length = 0
  await store.update('pdf', [
    { path: 'SKILL.md', contents: '---\nname: pdf\ndescription: new\n---\nnew body\n' },
    { path: 'references/new.md', contents: 'new' },
  ], 'anthropics/skills', origin)

  const skillMd = readFileSync(join(dir, 'SKILL.md'), 'utf-8')
  assert.match(skillMd, /new body/)
  assert.match(skillMd, /disable-model-invocation: true/)
  assert.equal(existsSync(join(dir, 'references/old.md')), false)
  assert.equal(readFileSync(join(dir, 'references/new.md'), 'utf-8'), 'new')
  const meta = JSON.parse(readFileSync(join(dir, '.skill-source.json'), 'utf-8')) as Record<string, unknown>
  assert.equal(meta.id, origin.id)
  assert.equal(meta.registryId, origin.registryId)
  assert.equal(meta.installedAt, installedAt)
  assert.equal(typeof meta.updatedAt, 'number')
  assert.ok(events.some(e => e.event === 'fs/observed'))

  const after = (await store.list()).find(r => r.name === 'pdf')
  assert.ok(after)
  assert.equal(after.installedAt, installedAt)
  assert.deepEqual(after.upstream, origin)
})

void test('legacy sidecars derive upstream from source, invalid sources stay unchecked', async () => {
  const cases: Array<[string, string, string | undefined]> = [
    ['legacy-pdf', 'anthropics/skills', 'anthropics/skills/legacy-pdf'],
    ['url-skill', 'https://github.com/anthropics/skills', undefined],
    ['nested-skill', 'owner/repo/sub', undefined],
    ['single-skill', 'local', undefined],
    ['dot-skill', 'owner/..', undefined],
  ]
  for (const [name, source] of cases) {
    const dir = dirFor(name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\nbody\n`)
    writeFileSync(join(dir, '.skill-source.json'), JSON.stringify({ source, installedAt: 500 }))
    summaries.push({
      name,
      description: name,
      source: 'lucky',
      provider: 'lucky',
      path: join(dir, 'SKILL.md'),
      resourceBase: { kind: 'directory', path: dir },
      invocation: { modelInvocable: true, userInvocable: true },
    })
  }
  const listed = await store.list()
  assert.deepEqual(listed.find(r => r.name === 'legacy-pdf')?.upstream, { id: 'anthropics/skills/legacy-pdf' })
  assert.equal(listed.find(r => r.name === 'url-skill')?.upstream, undefined)
  assert.equal(listed.find(r => r.name === 'nested-skill')?.upstream, undefined)
  assert.equal(listed.find(r => r.name === 'single-skill')?.upstream, undefined)
  assert.equal(listed.find(r => r.name === 'dot-skill')?.upstream, undefined)
})
