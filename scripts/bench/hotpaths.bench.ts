/**
 * Repeatable in-process hot-path benchmarks. Every run uses a throwaway home
 * directory and ephemeral localhost sockets — never the real ~/.lucky or the
 * shared 14521 port. Run with: pnpm bench
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest, Agent as HttpAgent, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, bench, describe } from 'vitest'
import type { WebSocket as WsSocket } from 'ws'

const tempHome = mkdtempSync(join(tmpdir(), 'lucky-bench-'))
process.env.USERPROFILE = tempHome
process.env.HOME = tempHome
process.env.XDG_CONFIG_HOME = join(tempHome, '.config')
process.once('exit', () => {
  try {
    rmSync(tempHome, { recursive: true, force: true })
  } catch {
    // Windows keeps SQLite handles open until process exit; the temp dir is disposable.
  }
})

/** Fixed iteration count (time: 0 disables tinybench's wall-clock minimum). */
const fixed = (iterations: number, warmupIterations = 0) => ({
  time: 0,
  iterations,
  warmupTime: 0,
  warmupIterations,
})
/** Matches the harness's old timeLoop warmup: min(20, max(2, iterations / 10)). */
const warmed = (iterations: number) => fixed(iterations, Math.min(20, Math.max(2, Math.floor(iterations / 10))))

// ── Usage ──────────────────────────────────────────────────────────────────

interface AggregateResult { all: { totalMessages: number }; bySession: unknown[] }
interface SessionResult { totalMessages: number }

const { writeUsageRow } = await import('@lucky/usage/store.js')
const { usageMethods, prewarmUsage } = await import('@lucky/api-server/rpc/usage.js')
const { readUsageFoldRows, readUsageRows } = await import('@lucky/usage/read.js')

const sessions = 40
const totalRows = 5000
const now = Date.now()
const dayMs = 86_400_000
for (let i = 0; i < totalRows; i++) {
  const created = now - (i % (20 * dayMs)) - 1000
  writeUsageRow(`s-${i % sessions}`, {
    messageId: `m-${i}`,
    createdAt: created,
    totalTokens: 1000 + (i % 500),
    inputTokens: 800 + (i % 300),
    outputTokens: 200 + (i % 200),
    cacheRead: 100 + (i % 100),
    cacheWrite: 50 + (i % 50),
    reasoningTokens: i % 70,
    model: `model-${i % 8}`,
    provider: `provider-${i % 6}`,
    latencyMs: 100 + (i % 900),
    statusCode: i % 17 === 0 ? 429 : 200,
    inputTokenSemantics: 1,
    inputCostUsd: null,
    outputCostUsd: null,
    cacheReadCostUsd: null,
    cacheWriteCostUsd: null,
    totalCostUsd: ((i % 97) / 1000).toFixed(6),
    task: 'main',
  })
}
const localWindowStart = (days: number): number => {
  const clock = new Date()
  const todayStart = new Date(clock.getFullYear(), clock.getMonth(), clock.getDate()).getTime()
  return todayStart - (days - 1) * dayMs
}

let benchRowSeq = 0
const writeColdBenchRow = (): void => {
  writeUsageRow(`s-${benchRowSeq % sessions}`, {
    messageId: `bench-first-open-${benchRowSeq++}`,
    createdAt: Date.now() - 1000,
    totalTokens: 1000,
    inputTokens: 800,
    outputTokens: 200,
    cacheRead: 100,
    cacheWrite: 50,
    reasoningTokens: 7,
    model: 'model-0',
    provider: 'provider-0',
    latencyMs: 150,
    statusCode: 200,
    inputTokenSemantics: 1,
    inputCostUsd: null,
    outputCostUsd: null,
    cacheReadCostUsd: null,
    cacheWriteCostUsd: null,
    totalCostUsd: '0.010000',
    task: 'main',
  })
}

let aggregateColdDays = 300
let foldIndex = 0
const foldWindows = [45, 44, 43, 42, 41]
let sessionColdCursor = 0
let readColdDays = 21

describe('usage', () => {
  bench('usage.aggregate cold (5000 rows/40 sessions)', () => {
    const result = usageMethods.aggregate({ days: aggregateColdDays-- }) as unknown as AggregateResult
    assert.equal(result.all.totalMessages, totalRows)
    assert.equal(result.bySession.length, sessions)
  }, fixed(5))

  bench('usage.aggregate fold only (rows pre-warmed)', () => {
    const days = foldWindows[foldIndex++ % foldWindows.length] ?? 45
    const result = usageMethods.aggregate({ days }) as unknown as AggregateResult
    assert.equal(result.all.totalMessages, totalRows)
    assert.equal(result.bySession.length, sessions)
  }, {
    ...fixed(5),
    setup: () => {
      for (const days of foldWindows) readUsageFoldRows({ from: localWindowStart(days), to: Date.now() })
    },
  })

  bench('usage.aggregate warm', () => {
    usageMethods.aggregate({ days: 30 })
  }, warmed(200))

  bench('usage.session cold', () => {
    const id = `s-${sessionColdCursor++ % sessions}`
    const sess = usageMethods.session({ id, days: 30 }) as unknown as SessionResult
    assert.equal(sess.totalMessages, totalRows / sessions)
  }, fixed(5))

  bench('usage.session warm', () => {
    usageMethods.session({ id: 's-3', days: 30 })
  }, warmed(50))

  bench('usage.providerStats warm', () => {
    usageMethods.providerStats({ startDate: now - 20 * dayMs, endDate: now + 1000 })
  }, warmed(100))

  bench('usage.modelStats warm', () => {
    usageMethods.modelStats({ startDate: now - 20 * dayMs, endDate: now + 1000 })
  }, warmed(100))

  bench('usage.trends warm', () => {
    usageMethods.trends({ startDate: now - 20 * dayMs, endDate: now + 1000 })
  }, warmed(100))

  bench('usage.requestLogs warm', () => {
    usageMethods.requestLogs({ page: 0, pageSize: 20, startDate: now - 20 * dayMs, endDate: now + 1000 })
  }, warmed(50))

  bench('usage.readUsageRows cold window', () => {
    const rows = readUsageRows({ from: now - readColdDays++ * dayMs, to: now + 1000 })
    assert.equal(rows.length, totalRows)
  }, fixed(5))

  bench('usage.readUsageRows warm', () => {
    readUsageRows({ from: now - 21 * dayMs, to: now + 1000 })
  }, warmed(200))

  bench('usage.first open cold (7d+168d aggregates after write)', () => {
    const recent = usageMethods.aggregate({ days: 7 }) as unknown as AggregateResult
    const heat = usageMethods.aggregate({ days: 168 }) as unknown as AggregateResult
    assert.equal(recent.all.totalMessages, totalRows + benchRowSeq)
    assert.ok(heat.all.totalMessages >= recent.all.totalMessages)
  }, { ...fixed(1), setup: writeColdBenchRow })

  bench('usage.first open after prewarm (7d+168d aggregates)', () => {
    const recent = usageMethods.aggregate({ days: 7 }) as unknown as AggregateResult
    const heat = usageMethods.aggregate({ days: 168 }) as unknown as AggregateResult
    assert.equal(recent.all.totalMessages, totalRows + benchRowSeq)
    assert.ok(heat.all.totalMessages >= recent.all.totalMessages)
  }, { ...fixed(200), setup: () => { writeColdBenchRow(); prewarmUsage() } })
})

// ── Providers ──────────────────────────────────────────────────────────────

interface ProviderModelFixture {
  id: string
  name: string
  input: string[]
  contextWindow: number
  maxTokens: number
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number }
}
interface ProviderRowFixture {
  id: string
  displayName: string
  baseUrl: string
  api: string
  apiKey: string
  icon: string
  iconUrl?: string
  iconColor: string
  category: string
  websiteUrl: string
  models: ProviderModelFixture[]
}
interface ProviderListResult { providers: ProviderRowFixture[]; defaultModel?: string }
interface PresetListResult { presets: Array<{ iconUrl?: string }> }
interface IconListResult { icons: Array<{ iconUrl?: string }> }

const registry = await import('@lucky/registry')
const providersPkg = await import('@lucky/providers')
const { handlers } = await import('@lucky/api-server/rpc/handlers.js')

const listProviders = handlers['providers.listProviders'] as unknown as (input: Record<string, unknown>) => Promise<ProviderListResult>
const providerPresets = handlers['providers.providerPresets'] as unknown as (input: Record<string, unknown>) => Promise<PresetListResult>
const providerIcons = handlers['providers.providerIcons'] as unknown as (input: Record<string, unknown>) => Promise<IconListResult>
const providerUsageConfig = handlers['providers.providerUsageConfig'] as unknown as (input: Record<string, unknown>) => { note?: string } | null

function makePresets(source: string, count: number): unknown[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${source}-p${i}`,
    name: `${source} Provider ${i}`,
    baseUrl: `https://${source}.example.com/${i}`,
    api: i % 2 === 0 ? 'openai_chat' : 'anthropic',
    icon: `${source}-icon-${i % 20}`,
    iconColor: '#123456',
    category: 'third_party',
    websiteUrl: `https://${source}.example.com/${i}`,
    apiKeyField: 'ANTHROPIC_AUTH_TOKEN',
    models: Array.from({ length: 8 }, (_, m) => `model-${i}-${m}`),
    source,
  }))
}

function makeIcons(source: string, count: number): unknown[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${source}-icon-${i}`,
    name: `${source} Icon ${i}`,
    keywords: [source, `icon-${i}`],
  }))
}

const providersCount = 60
const modelsPer = 12
const rows: ProviderRowFixture[] = Array.from({ length: providersCount }, (_, i) => ({
  id: `provider-${i}`,
  displayName: `Provider ${i}`,
  baseUrl: `https://provider-${i}.example.com`,
  api: 'openai_chat',
  apiKey: `key-${i}`,
  icon: i < 10 ? `bench-a-icon-${i}` : `bench-b-icon-${i % 20}`,
  iconColor: '#abcdef',
  category: 'third_party',
  websiteUrl: `https://provider-${i}.example.com`,
  models: Array.from({ length: modelsPer }, (_, m) => ({
    id: `model-${i}-${m}`,
    name: `Model ${i}-${m}`,
    input: ['text'],
    contextWindow: 128000,
    maxTokens: 8192,
    cost: { input: 0.001, output: 0.002, cacheRead: 0.0001, cacheWrite: 0.0002 },
  })),
}))
let watchListener: ((next: ProviderRowFixture[]) => void) | undefined
const fakeSvc = {
  list: () => Promise.resolve(rows),
  add: () => Promise.resolve(),
  update: () => Promise.resolve(),
  remove: () => Promise.resolve(),
  setApiKey: () => Promise.resolve(),
  watch: (listener: (next: ProviderRowFixture[]) => void) => {
    watchListener = listener
    return () => undefined
  },
}
const fakeCtx = {
  providers: fakeSvc,
  agentDefaultModel: { currentSelection: () => ({ provider: 'provider-0', model: 'model-0-0' }) },
}
await providersPkg.initProvidersBridge(() => Promise.resolve(fakeCtx as never))

let presetsA = makePresets('bench-a', 150)
const presetsB = makePresets('bench-b', 150)
const iconsA = makeIcons('bench-a', 120)
const iconsB = makeIcons('bench-b', 120)
const usageConfigA = {
  templates: [],
  defaults: {},
  codingPlans: [],
  balances: [],
  strings: {},
  tierLabels: {},
  note: 'a',
}
const adapterA = {
  meta: { id: 'bench-a', kind: 'provider', label: 'Bench A', sub: '', baseUrlRequired: false, searchable: true },
  presets: () => presetsA,
  icons: () => iconsA,
  icon: (slug: string) => (slug.startsWith('bench-a-') ? { bytes: new Uint8Array(1), contentType: 'image/svg+xml' } : null),
  usageConfig: () => usageConfigA,
}
const adapterB = {
  meta: { id: 'bench-b', kind: 'provider', label: 'Bench B', sub: '', baseUrlRequired: false, searchable: true },
  presets: () => presetsB,
  icons: () => iconsB,
  icon: (slug: string) => (slug.startsWith('bench-b-') ? { bytes: new Uint8Array(1), contentType: 'image/svg+xml' } : null),
}
const offA = registry.registerRegistryAdapter(adapterA as never)
const offB = registry.registerRegistryAdapter(adapterB as never)

const listed = await listProviders({})
assert.equal(listed.providers.length, providersCount)
assert.equal(listed.defaultModel, 'provider-0/model-0-0')
assert.ok(listed.providers[0]?.iconUrl?.includes('/media/providers/bench-a/'))
assert.ok(listed.providers[30]?.iconUrl?.includes('/media/providers/bench-b/'))

const presetResult = await providerPresets({})
assert.equal(presetResult.presets.length, 300)
assert.ok(presetResult.presets[0]?.iconUrl?.includes('/media/providers/bench-a/'))
const iconsResult = await providerIcons({})
assert.equal(iconsResult.icons.length, 240)
assert.equal(iconsResult.icons[0]?.iconUrl, '/media/providers/bench-a/bench-a-icon-0')
assert.equal(providerUsageConfig({})?.note, 'a')

// Cache invalidation: a rebuilt preset array and a store row emission must
// refresh the handler caches. Restore the baseline fixture afterwards.
const baselinePresetsA = presetsA
presetsA = [...presetsA, ...makePresets('bench-a-extra', 1)]
assert.equal((await providerPresets({})).presets.length, 301)
presetsA = baselinePresetsA
assert.equal((await providerPresets({})).presets.length, 300)
const nextRows = [...rows, { ...rows[0], id: 'provider-new', displayName: 'Provider New', icon: 'bench-a-icon-1' }]
watchListener?.(nextRows)
const refreshedList = await listProviders({})
assert.equal(refreshedList.providers.length, providersCount + 1)
assert.ok(refreshedList.providers.some(p => p.id === 'provider-new'))
watchListener?.(rows)
assert.equal((await listProviders({})).providers.length, providersCount)

let adaptersReleased = false
const releaseAdapters = (): void => {
  if (adaptersReleased) return
  adaptersReleased = true
  offA()
  offB()
}

const { dispatchRpc, handleRpcRequest } = await import('@lucky/api-server/rpc/index.js')
const body = JSON.stringify({ rpcId: 'bench-rpc', payload: { args: { input: {} } } })
const dispatch = async (): Promise<void> => {
  const request = new Request('http://127.0.0.1/api/providers/providerUsageConfig', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })
  const response = await dispatchRpc(request)
  assert.equal(response.status, 200)
  const json = await response.json() as { type?: string; result?: { ok?: boolean } }
  assert.equal(json.type, 'server-response')
  assert.equal(json.result?.ok, true)
}

const httpServer = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const ctx = { req, res, url, pathname: url.pathname, params: {}, signal: new AbortController().signal }
  const fail = (): void => {
    if (!res.headersSent) res.statusCode = 500
    if (!res.writableEnded) res.end()
  }
  void handleRpcRequest(ctx).catch(fail)
})
await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve))
const httpAddress = httpServer.address()
assert.ok(httpAddress !== null && typeof httpAddress === 'object')
const agent = new HttpAgent({ keepAlive: true, maxSockets: 1 })
const post = (): Promise<void> => new Promise((resolve, reject) => {
  const req = httpRequest({
    host: '127.0.0.1',
    port: httpAddress.port,
    path: '/api/providers/providerUsageConfig',
    method: 'POST',
    agent,
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
  }, (res) => {
    res.resume()
    res.on('end', () => {
      if (res.statusCode === 200) resolve()
      else reject(new Error(`http rpc status ${res.statusCode}`))
    })
    res.on('error', reject)
  })
  req.on('error', reject)
  req.end(body)
})
let httpCleaned = false
const cleanupHttp = (): void => {
  if (httpCleaned) return
  httpCleaned = true
  agent.destroy()
  httpServer.close()
}
process.once('exit', cleanupHttp)

describe('providers', () => {
  bench('providers.listProviders warm', async () => {
    await listProviders({})
  }, warmed(200))

  bench('providers.providerPresets warm', async () => {
    await providerPresets({})
  }, warmed(300))

  bench('providers.providerIcons warm', async () => {
    await providerIcons({})
  }, warmed(300))

  bench('providers.providerUsageConfig warm', () => {
    providerUsageConfig({})
  }, warmed(500))

  bench('rpc.dispatchRpc providerUsageConfig', dispatch, {
    ...warmed(1000),
    setup: releaseAdapters,
  })

  bench('rpc.http roundtrip providerUsageConfig', post, {
    ...warmed(300),
    teardown: (_task, mode) => {
      if (mode === 'run') cleanupHttp()
    },
  })
})

// ── WebSocket fan-out ──────────────────────────────────────────────────────

const { WebSocket } = await import('ws')
const { bus } = await import('@lucky/events')
const { attachEventsWebSocket } = await import('@lucky/api-server/ws-events.js')

const server: Server = createServer((_req, res) => {
  res.statusCode = 404
  res.end()
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
assert.ok(address !== null && typeof address === 'object')
const port = address.port
attachEventsWebSocket(server)

interface WsClient {
  ws: WsSocket
  sessionId: string | null
  received: Array<{ seq?: number; type?: string }>
}
const clients: WsClient[] = []
const connect = (sessionId: string | null): Promise<WsClient> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${sessionId === null ? '' : `?sessionId=${encodeURIComponent(sessionId)}`}`)
    const client: WsClient = { ws, sessionId, received: [] }
    let ready = false
    ws.on('message', (raw: Buffer) => {
      const msg = JSON.parse(raw.toString()) as { payload?: { type?: string; seq?: number } }
      if (msg.payload?.type === 'gateway.ready') {
        if (!ready) {
          ready = true
          resolve(client)
        }
        return
      }
      client.received.push({ seq: msg.payload?.seq, type: msg.payload?.type })
    })
    ws.on('error', reject)
  })

const totalClients = 64
const wsSessions = 16
for (let i = 0; i < totalClients; i++) {
  clients.push(await connect(`s-${i % wsSessions}`))
}
const text = 'x'.repeat(180)

const waitForCounts = (expected: number[], timeoutMs = 15000): Promise<number> => new Promise((resolve, reject) => {
  const deadline = Date.now() + timeoutMs
  const tick = (): void => {
    if (clients.every((c, i) => c.received.length >= (expected[i] ?? 0))) {
      resolve(performance.now())
      return
    }
    if (Date.now() > deadline) {
      reject(new Error(`ws timeout: ${clients.map((c, i) => `${c.received.length}/${expected[i]}`).join(',')}`))
      return
    }
    setTimeout(tick, 2)
  }
  tick()
})

const broadcasts = 200
const filtered = 1600
const expectedFiltered = clients.map((c) => {
  let n = 0
  for (let seq = 0; seq < filtered; seq++) if (c.sessionId === `s-${seq % wsSessions}`) n++
  return n
})

// Full ordering verification once, outside the timed benches.
{
  for (const c of clients) c.received.length = 0
  const done = waitForCounts(clients.map(() => broadcasts))
  for (let seq = 0; seq < broadcasts; seq++) bus.emit('bench:tick', { seq, text })
  await done
  for (const c of clients) {
    assert.equal(c.received.length, broadcasts)
    for (let i = 0; i < broadcasts; i++) assert.equal(c.received[i]?.seq, i)
  }
  for (const c of clients) c.received.length = 0
  const filteredDone = waitForCounts(expectedFiltered)
  for (let seq = 0; seq < filtered; seq++) bus.emit('bench:tick', { seq, text, sessionId: `s-${seq % wsSessions}` })
  await filteredDone
  for (const [i, c] of clients.entries()) {
    assert.equal(c.received.length, expectedFiltered[i])
    let last = -1
    for (const ev of c.received) {
      assert.ok(typeof ev.seq === 'number' && ev.seq > last)
      last = ev.seq
    }
  }
}

let wsCleaned = false
const cleanupWs = (): void => {
  if (wsCleaned) return
  wsCleaned = true
  for (const c of clients) c.ws.close()
  server.close()
}
process.once('exit', cleanupWs)

describe('ws-events', () => {
  bench('ws.broadcast emit + delivery (200 events x 64 clients)', async () => {
    for (const c of clients) c.received.length = 0
    const done = waitForCounts(clients.map(() => broadcasts))
    for (let seq = 0; seq < broadcasts; seq++) bus.emit('bench:tick', { seq, text })
    await done
    for (const c of clients) assert.equal(c.received.length, broadcasts)
  }, fixed(3))

  bench('ws.filtered emit + delivery (1600 events x 64 clients)', async () => {
    for (const c of clients) c.received.length = 0
    const done = waitForCounts(expectedFiltered)
    for (let seq = 0; seq < filtered; seq++) bus.emit('bench:tick', { seq, text, sessionId: `s-${seq % wsSessions}` })
    await done
    for (const [i, c] of clients.entries()) assert.equal(c.received.length, expectedFiltered[i])
  }, {
    ...fixed(3),
    teardown: (_task, mode) => {
      if (mode === 'run') cleanupWs()
    },
  })
})

// ── Skill store list + dir-meta cache ──────────────────────────────────────

interface SkillSummaryFixture {
  name: string
  description: string
  source: string
  provider: string
  path: string
  resourceBase: { kind: 'directory'; path: string }
  invocation: { modelInvocable: boolean; userInvocable: boolean }
}
interface SkillStoreFace {
  list(): Promise<Array<{ name: string; source?: string; installedAt: number }>>
}
interface BenchCtx {
  provide(name: string, value: unknown): void
  get(name: string): unknown
  emit(event: string, ...args: unknown[]): void
  plugin(...args: unknown[]): unknown
}

const skillsRoot = join(tempHome, '.lucky', 'skills')
const skillCount = 80
const summaries: SkillSummaryFixture[] = []
for (let i = 0; i < skillCount; i++) {
  const dir = join(skillsRoot, `skill-${i}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: skill-${i}\ndescription: skill ${i}\n---\nbody\n`)
  if (i % 2 === 0) writeFileSync(join(dir, '.skill-source.json'), JSON.stringify({ source: 'bench/owner/skill', installedAt: 1000 + i }))
  summaries.push({
    name: `skill-${i}`,
    description: `skill ${i}`,
    source: 'bench',
    provider: 'lucky',
    path: join(dir, 'SKILL.md'),
    resourceBase: { kind: 'directory', path: dir },
    invocation: { modelInvocable: true, userInvocable: true },
  })
}

const { Context } = await import('@deepseek-ai/cordis')
const skillPlugin = await import('@lucky/dsh-skill')
const makeSkillStore = async (listed: SkillSummaryFixture[]): Promise<{ store: SkillStoreFace; emit: (event: string) => void }> => {
  const ctx = new Context() as unknown as BenchCtx
  ctx.provide('skills', {
    list: () => Promise.resolve(listed),
    get: (name: string) => {
      const hit = listed.find(s => s.name === name)
      return Promise.resolve(hit === undefined ? undefined : { ...hit, content: 'body' })
    },
  })
  ctx.provide('agentPresets', {
    acquireScope: () => Promise.resolve({ key: {}, [Symbol.asyncDispose]: () => Promise.resolve() }),
  })
  ctx.plugin = () => undefined
  await skillPlugin.apply(ctx as never, {})
  const store = ctx.get('skillStore') as SkillStoreFace | undefined
  assert.ok(store)
  return { store, emit: (event) => { ctx.emit(event) } }
}

// Cold fixture: untouched skill dirs so the first list pays the full fs walk.
const coldRoot = join(skillsRoot, 'cold')
const coldSummaries: SkillSummaryFixture[] = []
for (let i = 0; i < skillCount; i++) {
  const dir = join(coldRoot, `cold-${i}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: cold-${i}\ndescription: cold ${i}\n---\nbody\n`)
  if (i % 2 === 0) writeFileSync(join(dir, '.skill-source.json'), JSON.stringify({ installedAt: 2000 + i }))
  coldSummaries.push({
    name: `cold-${i}`,
    description: `cold ${i}`,
    source: 'bench',
    provider: 'lucky',
    path: join(dir, 'SKILL.md'),
    resourceBase: { kind: 'directory', path: dir },
    invocation: { modelInvocable: true, userInvocable: true },
  })
}
const coldSkill = await makeSkillStore(coldSummaries)

const warm = await makeSkillStore(summaries)
const store = warm.store

const first = await store.list()
assert.equal(first.length, skillCount)
assert.equal(first[0]?.source, 'bench/owner/skill')
assert.equal((first[1]?.installedAt ?? 0) > 0, true)

// Cache invalidation on the registry's change event.
writeFileSync(join(skillsRoot, 'skill-0', '.skill-source.json'), JSON.stringify({ source: 'changed/source', installedAt: 4242 }))
warm.emit('skills/change')
const afterChange = await store.list()
assert.equal(afterChange[0]?.source, 'changed/source')
assert.equal(afterChange[0]?.installedAt, 4242)

describe('skillStore', () => {
  bench('skillStore.list cold (80 dirs)', async () => {
    const rows = await coldSkill.store.list()
    assert.equal(rows.length, skillCount)
  }, fixed(1))

  bench('skillStore.list first open after prewarm (80 dirs)', async () => {
    const rows = await coldSkill.store.list()
    assert.equal(rows.length, skillCount)
  }, fixed(1))

  bench('skillStore.list warm (dir-meta cache)', async () => {
    await store.list()
  }, warmed(200))
})

// ── cc-switch first-call extraction cache ──────────────────────────────────

const { ccSwitchUsageConfig } = await import('@lucky/cc-switch/cc-switch.js')
const ccSwitchPlugin = await import('@lucky/cc-switch')
const ccFixtureDir = join(tempHome, 'cc-switch')
mkdirSync(ccFixtureDir, { recursive: true })
const ccCleanupFiles: string[] = []
const ccIconBase64 = Buffer.alloc(18_000, 0x41).toString('base64')
const ccFixturePayload = (note: string): string => JSON.stringify({
  version: 3,
  presets: Array.from({ length: 120 }, (_, i) => ({
    id: `provider-${i}`,
    name: `Provider ${i}`,
    baseUrl: `https://provider-${i}.example.com`,
    api: 'openai_chat',
    models: Array.from({ length: 12 }, (_, m) => `model-${i}-${m}`),
  })),
  iconList: Array.from({ length: 80 }, (_, i) => ({ id: `icon-${i}`, name: `Icon ${i}` })),
  icons: Array.from({ length: 80 }, (_, i) => ({ name: `icon-${i}`, contentType: 'image/svg+xml', base64: ccIconBase64 })),
  usage: { templates: [], defaults: {}, codingPlans: [], balances: [], strings: { bench: note }, tierLabels: {} },
})
const makeCcFixture = (index: number, note: string): { exe: string; note: string } => {
  const exe = join(ccFixtureDir, `cc-switch-${index}.exe`)
  writeFileSync(exe, 'bench')
  const seconds = 1_700_000_000 + index
  utimesSync(exe, seconds, seconds)
  const key = String(statSync(exe).mtimeMs).replace(/D/gu, '')
  const id = createHash('sha1').update(exe).digest('hex').slice(0, 12)
  const cacheFile = join(tmpdir(), `lucky-cc-switch-${id}-${key}.json`)
  writeFileSync(cacheFile, ccFixturePayload(note))
  ccCleanupFiles.push(cacheFile)
  return { exe, note }
}
process.once('exit', () => {
  for (const file of ccCleanupFiles) {
    try {
      rmSync(file, { force: true })
    } catch {
      /* disposable cache file */
    }
  }
})

afterAll(() => {
  for (const file of ccCleanupFiles) {
    try {
      rmSync(file, { force: true })
    } catch {
      /* disposable cache file */
    }
  }
})

const ccColdFixtures = Array.from({ length: 5 }, (_, i) => makeCcFixture(i, `cold-${i}`))
let ccColdCursor = 0

const ccFakeHostCtx = () => ({
  effect: (fn: () => (() => void) | undefined) => fn(),
  lucky: { adapters: { register: () => () => undefined, registerSource: () => () => undefined } },
})

const ccPrewarmFixture = makeCcFixture(50, 'plugin-warm')
process.env.CC_SWITCH_EXE = ccPrewarmFixture.exe
void ccSwitchPlugin.apply(ccFakeHostCtx() as never)
await new Promise<void>(resolve => setImmediate(resolve))

describe('cc-switch', () => {
  bench('cc-switch first open after prewarm (in-memory)', () => {
    // The plugin apply above already kicked the extraction off-path.
    process.env.CC_SWITCH_EXE = ccPrewarmFixture.exe
    const config = ccSwitchUsageConfig()
    assert.equal(config?.strings.bench, ccPrewarmFixture.note)
  }, fixed(1))

  bench('cc-switch usage config warm (in-memory)', () => {
    assert.equal(ccSwitchUsageConfig()?.strings.bench, ccPrewarmFixture.note)
  }, warmed(500))

  bench('cc-switch first call cold (disk cache)', () => {
    const fixture = ccColdFixtures[ccColdCursor++ % ccColdFixtures.length]
    assert.ok(fixture)
    process.env.CC_SWITCH_EXE = fixture.exe
    const config = ccSwitchUsageConfig()
    assert.equal(config?.strings.bench, fixture.note)
  }, fixed(5))

  bench('cc-switch plugin apply (extraction deferred)', () => {
    const fixture = ccColdFixtures[ccColdCursor++ % ccColdFixtures.length]
    assert.ok(fixture)
    process.env.CC_SWITCH_EXE = fixture.exe
    const ctx = ccFakeHostCtx()
    void ccSwitchPlugin.apply(ctx as never)
  }, fixed(10))
})

// ── Client runtime helpers ────────────────────────────────────────────────

const storage = new Map<string, string>([['lucky:baseUrl', 'http://127.0.0.1:43210/']])
const g = globalThis as unknown as {
  localStorage: {
    getItem(key: string): string | null
    setItem(key: string, value: string): void
    removeItem(key: string): void
  }
  location: { origin: string; search: string; href: string }
  window: {
    addEventListener(...args: unknown[]): void
    setTimeout: typeof setTimeout
    clearTimeout: typeof clearTimeout
    location: { origin: string; search: string; href: string }
  }
}
g.localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value) },
  removeItem: (key: string) => { storage.delete(key) },
}
g.location = { origin: 'http://127.0.0.1:5173', search: '?agent=main', href: 'http://127.0.0.1:5173/?agent=main' }
g.window = {
  addEventListener: () => undefined,
  setTimeout,
  clearTimeout,
  location: g.location,
}
const settings = await import('@lucky/client-runtime/stores/client-settings.js')
const base = await import('@lucky/client-runtime/apis/base.js')
const events = await import('@lucky/client-runtime/apis/events.js')
settings.setActiveSession('main')

assert.equal(await base.getBackendUrl(), 'http://127.0.0.1:43210')
assert.equal(await base.windowSessionId(), 'main')
assert.equal(await events.eventsSocketUrl(), 'ws://127.0.0.1:43210/ws?sessionId=main')

// Cache invalidation: a base-URL write and a window query change both apply.
await settings.updateSettings({ baseUrl: 'http://127.0.0.1:5555/' })
assert.equal(await base.getBackendUrl(), 'http://127.0.0.1:5555')
g.location.search = '?agent=helper'
assert.equal(await base.windowSessionId(), 'helper')
g.location.search = '?agent=main'
assert.equal(await base.windowSessionId(), 'main')
await settings.updateSettings({ baseUrl: 'http://127.0.0.1:43210/' })
assert.equal(await base.getBackendUrl(), 'http://127.0.0.1:43210')

describe('client-runtime', () => {
  bench('client.getBackendUrl', async () => {
    await base.getBackendUrl()
  }, warmed(5000))
  bench('client.windowSessionId', async () => {
    await base.windowSessionId()
  }, warmed(5000))
  bench('client.eventsSocketUrl', async () => {
    await events.eventsSocketUrl()
  }, warmed(3000))
})

// ── Agent-runtime fixture (shared mock slot for MCP/tools/sessions/gateway) ──

interface RuntimeSlotFixture {
  provider?: {
    id: string
    info(): { id: string; version: string; generation: number; ready: boolean; port: number | null; authUrl: string | null }
    context(): unknown
  }
  info: Record<string, unknown>
}
const benchmarkRuntime = globalThis as unknown as Record<symbol, RuntimeSlotFixture | undefined>
const runtimeSlot = (benchmarkRuntime[Symbol.for('lucky.agentRuntime')] ??= {
  info: { id: 'none', version: 'unknown', generation: 0, ready: false, port: null, authUrl: null },
})
let activeAgentCtx: unknown
runtimeSlot.provider = {
  id: 'bench',
  info: () => ({ id: 'bench', version: '0.0.0-bench', generation: 1, ready: true, port: null, authUrl: null }),
  context: () => activeAgentCtx,
}

// ── MCP list ───────────────────────────────────────────────────────────────

const mcpPlugin = await import('@lucky/dsh-mcp')
const mcpServerCount = 40
const mcpEntries: Record<string, Record<string, unknown>> = {}
const mcpViews: Array<{ name: string; configured: boolean; status: Record<string, unknown> }> = []
for (let i = 0; i < mcpServerCount; i++) {
  const stdio = i % 2 === 0
  mcpEntries[`bench-srv-${i}`] = {
    transport: stdio ? 'stdio' : 'streamable-http',
    command: stdio ? 'node' : '',
    args: stdio ? ['server.js', '--port', String(3000 + i)] : [],
    env: stdio ? { TOKEN: `tok-${i}`, DEBUG: '1' } : {},
    cwd: '',
    url: stdio ? '' : `https://mcp-${i}.example.com`,
    headers: stdio ? {} : { Authorization: `Bearer x-${i}` },
    enabled: true,
  }
  mcpViews.push({
    name: `bench-srv-${i}`,
    configured: true,
    status: i % 3 === 0
      ? { state: 'connected', toolCount: i % 5 }
      : i % 7 === 0
        ? { state: 'failed', lastError: 'boom' }
        : { state: 'connecting' },
  })
}
mcpViews.push({ name: 'bench-plugin-srv', configured: false, status: { state: 'connected', toolCount: 3 } })
const mcpManagerFixture = {
  config: { servers: { get: () => mcpEntries } },
  list: () => mcpViews,
  restart: () => Promise.resolve(),
  startAuthorization: () => Promise.resolve({ phase: 'idle' }),
}
const mcpEditorFixture = {
  configuration: () => [{ entry: { options: { id: 'mcp-bench', name: '@deepseek-ai/dsh-mcp-manager' } } }],
}
const mcpSettingsFixture = { mutate: () => Promise.resolve() }
const mcpCtx = new Context() as unknown as BenchCtx
mcpCtx.provide('mcpManager', mcpManagerFixture)
mcpCtx.provide('configEditor', mcpEditorFixture)
mcpCtx.provide('settings', mcpSettingsFixture)
mcpPlugin.apply(mcpCtx as never, {})
const mcpService = mcpCtx.get('mcp') as { list(): Promise<unknown[]> }
const mcpRaw = (mcpService as unknown as Record<symbol, { list(): Promise<unknown[]> }>)[Symbol.for('cordis.original')] ?? mcpService
assert.equal((await mcpService.list()).length, mcpServerCount + 1)
const listMcpServers = handlers['mcp.listServers'] as unknown as () => Promise<{ servers: unknown[] }>
assert.equal((await (async () => { activeAgentCtx = mcpCtx; return listMcpServers() })()).servers.length, mcpServerCount + 1)

describe('mcp', () => {
  bench('mcp.listServers warm (40 servers)', async () => {
    const result = await listMcpServers()
    assert.equal(result.servers.length, mcpServerCount + 1)
  }, { ...warmed(300), setup: () => { activeAgentCtx = mcpCtx } })

  bench('mcp.dshList (40 servers)', async () => {
    const rows = await mcpRaw.list()
    assert.equal(rows.length, mcpServerCount + 1)
  }, { ...warmed(300), setup: () => { activeAgentCtx = mcpCtx } })
})

// ── Tool catalog list ──────────────────────────────────────────────────────

const toolDeclared = Array.from({ length: 12 }, (_, i) => ({
  name: `lucky-tool-${i}`,
  description: `Lucky tool ${i}`,
  source: i < 2 ? 'live2d' : 'builtin',
  enabled: i % 5 !== 0,
  toggleable: true,
}))
const toolServerCount = 20
const toolServers = Array.from({ length: toolServerCount }, (_, i) => ({ name: `bench-srv-${i}` }))
const toolLive = [
  ...toolDeclared.map(t => ({ name: t.name, description: `Live ${t.name}` })),
  ...Array.from({ length: 120 }, (_, i) => ({
    name: `mcp__bench-srv-${i % toolServerCount}__tool-${i}`,
    description: `MCP tool ${i}`,
  })),
  ...Array.from({ length: 160 }, (_, i) => ({ name: `native-tool-${i}`, description: `Native tool ${i}` })),
]
const toolCtx = {
  toolCatalog: { list: () => Promise.resolve(toolDeclared), setEnabled: () => Promise.resolve() },
  mcp: { list: () => Promise.resolve(toolServers) },
  tools: { getAll: () => toolLive },
}
const listTools = handlers['toolCatalog.listTools'] as unknown as () => Promise<{
  tools: Array<{ name: string; source: string; toggleable: boolean }>
  enabled: Record<string, boolean>
}>
activeAgentCtx = toolCtx
const toolListResult = await listTools()
assert.equal(toolListResult.tools.length, toolLive.length)
assert.equal(toolListResult.tools.filter(t => t.source === 'mcp').length, 120)
assert.equal(Object.keys(toolListResult.enabled).length, 12)

describe('toolCatalog', () => {
  bench('toolCatalog.listTools warm (12 declared / 20 MCP / 280 live)', async () => {
    const result = await listTools()
    assert.equal(result.tools.length, toolLive.length)
  }, { ...warmed(300), setup: () => { activeAgentCtx = toolCtx } })
})

// ── Sessions list (dsh-core list + RPC handler) ────────────────────────────

const dshPaths = await import('@lucky/dsh-core/session-config.js')
const sessionActive = await import('@lucky/session/active.js')
sessionActive.setActiveSession('sess-0')
const sessionTotal = 80
const heavyPersistenceRows = Array.from({ length: sessionTotal }, (_, i) => ({
  header: {
    id: `sess-${i}`,
    createdAt: 1_700_000_000_000 + i * 1000,
    ...(i % 3 === 0 ? { cwd: `C:\\work\\session-${i}` } : {}),
  },
  revision: 100 + i,
}))
const heavySessionCtx = {
  sessionPersistence: { list: () => Promise.resolve(heavyPersistenceRows) },
  sessions: { get: () => undefined },
  sessionProjections: { stateOf: () => undefined },
  get: (name: string) => (name === 'workspaceRegistry' ? { archivedSessionIds: [] } : undefined),
}
const cooldSessionRows = Array.from({ length: sessionTotal }, (_, i) => ({
  header: { id: `cold-sess-${i}`, createdAt: 1_700_100_000_000 + i * 1000 },
  revision: 200 + i,
}))
const coldSessionCtx = {
  sessionPersistence: { list: () => Promise.resolve(cooldSessionRows) },
  sessions: { get: () => undefined },
  sessionProjections: { stateOf: () => undefined },
  get: (name: string) => (name === 'workspaceRegistry' ? { archivedSessionIds: [] } : undefined),
}
activeAgentCtx = heavySessionCtx
assert.equal((await dshPaths.listSessions()).length, sessionTotal)

// RPC handler fixture: a sessionConsole whose reads resolve immediately.
const rpcSessionConfigs = Array.from({ length: sessionTotal }, (_, i) => ({
  id: `rpc-sess-${i}`,
  persona: 'lucky',
  model: i % 4 === 0 ? '' : `provider-${i % 3}/model-${i % 5}`,
  effort: 'auto',
  createdAt: 1_700_200_000_000 + i * 1000,
  updatedAt: 1_700_200_500_000 + i * 1000,
  ...(i % 3 === 0 ? { cwd: `C:\\work\\rpc-${i}` } : {}),
  ...(i % 2 === 0 ? { title: `Session ${i}` } : {}),
}))
const rpcSessionById = new Map(rpcSessionConfigs.map(s => [s.id, s]))
const rpcSessionViews = new Map(rpcSessionConfigs.map((s, i) => [s.id, {
  blank: i === 1,
  contextPressure: { projectedTokens: 1000 + i, contextWindow: 128000 },
  tokenUsage: {
    uncachedInputTokens: 500 + i,
    cacheReadTokens: 100,
    cacheWriteTokens: 20,
    outputTokens: 80,
  },
}]))
const rpcSessionStats = new Map(rpcSessionConfigs.map((s, i) => [s.id, {
  id: s.id,
  modelId: s.model || 'provider-0/model-0',
  effort: 'auto',
  contextWindow: 128000,
  maxTokens: 8192,
  currentTokens: 1000 + i,
  usage: (1000 + i) / 128000,
  byKind: { system: 1, user: 1, context: 0, compacted: 0, message: 2, tool: 1, subtool: 0 },
  tokensByRole: { input: 600, output: 80 },
  cacheRead: 100,
  cacheWrite: 20,
  cost: 0.01,
}]))
const rpcSessionConsole = {
  list: ({ light }: { light: boolean }) => Promise.resolve(rpcSessionConfigs.map(s => (
    light ? { ...s, title: undefined } : s
  ))),
  ids: () => Promise.resolve(rpcSessionConfigs.map(s => s.id)),
  get: (id: string) => {
    const config = rpcSessionById.get(id)
    return Promise.resolve(config === undefined ? null : { config })
  },
  views: (id: string) => Promise.resolve(rpcSessionViews.get(id)),
  stats: (id: string) => Promise.resolve(rpcSessionStats.get(id)),
  firstPrompt: () => Promise.resolve('First prompt'),
  reasoning: () => Promise.resolve(null),
}
const rpcSessionCtx = {
  sessionConsole: rpcSessionConsole,
  sessionPersistence: { list: () => Promise.resolve(heavyPersistenceRows) },
  sessions: { get: () => undefined },
  sessionProjections: { stateOf: () => undefined },
  get: (name: string) => (name === 'workspaceRegistry' ? { archivedSessionIds: [] } : undefined),
}
const sessionListHandler = (await import('@lucky/api-server/rpc/session.js')).handlers['sessions.list'] as unknown as (
  input: Record<string, unknown>,
) => Promise<{ data: Array<{ id: string; boundPersona: string | null }>; limit: number }>
activeAgentCtx = rpcSessionCtx
const lightHandlerResult = await sessionListHandler({ stats: '0' })
assert.equal(lightHandlerResult.data.length, sessionTotal)
const heavyHandlerResult = await sessionListHandler({})
assert.equal(heavyHandlerResult.data.length, sessionTotal - 1)

describe('sessions', () => {
  bench('sessions.listLight warm (80 sessions)', async () => {
    const rows = await dshPaths.listSessionsLight()
    assert.equal(rows.length, sessionTotal)
  }, { ...warmed(200), setup: () => { activeAgentCtx = heavySessionCtx } })

  bench('sessions.listLight cold (80 sessions, no memo)', async () => {
    const rows = await dshPaths.listSessionsLight()
    assert.equal(rows.length, sessionTotal)
  }, {
    ...fixed(10),
    setup: () => {
      activeAgentCtx = coldSessionCtx
      for (let i = 0; i < sessionTotal; i++) dshPaths.invalidateCacheFor(`cold-sess-${i}`)
    },
  })

  bench('sessions.list heavy warm (80 sessions, memoized)', async () => {
    const rows = await dshPaths.listSessions()
    assert.equal(rows.length, sessionTotal)
  }, { ...warmed(100), setup: () => { activeAgentCtx = heavySessionCtx } })

  bench('rpc sessions.list light (80 sessions)', async () => {
    const result = await sessionListHandler({ stats: '0' })
    assert.equal(result.data.length, sessionTotal)
  }, { ...warmed(100), setup: () => { activeAgentCtx = rpcSessionCtx } })

  bench('rpc sessions.list heavy (80 sessions)', async () => {
    const result = await sessionListHandler({})
    assert.equal(result.data.length, sessionTotal - 1)
  }, { ...fixed(20), setup: () => { activeAgentCtx = rpcSessionCtx } })
})

// ── Plugins list ───────────────────────────────────────────────────────────

process.env.DSH_HOME = join(tempHome, '.dsh')
const pluginProfileRoot = join(tempHome, '.dsh', 'profiles', 'web')
const pluginCount = 30
mkdirSync(join(pluginProfileRoot, 'plugins'), { recursive: true })
const pluginDependencies: Record<string, string> = {}
const pluginBundles: string[] = []
for (let i = 0; i < pluginCount; i++) {
  const name = `bench-plugin-${i}`
  const dir = join(pluginProfileRoot, 'plugins', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'client.js'), 'export default {}\n')
  writeFileSync(join(dir, 'index.js'), 'export const name = "bench-plugin"\n')
  writeFileSync(join(dir, 'patch.yml'), '- id: bench\n')
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name,
    version: '1.0.0',
    description: `Bench plugin ${i}`,
    keywords: ['lucky-agent'],
    main: './index.js',
    exports: { '.': './index.js', './client': './client.js' },
    lucky: {
      client: { platform: 'web' },
      ...(i % 2 === 0 ? { windows: [{ id: `window-${i}`, title: `Window ${i}`, width: 800, height: 600 }] } : {}),
    },
    ...(i % 3 === 0 ? { dsh: { bundle: { patch: './patch.yml' } } } : {}),
  }))
  pluginDependencies[name] = `file:./plugins/${name}`
  if (i % 3 === 0) pluginBundles.push(name)
}
writeFileSync(join(pluginProfileRoot, 'package.json'), JSON.stringify({
  name: 'lucky-bench-profile',
  private: true,
  dependencies: pluginDependencies,
  dsh: { profile: { bundles: pluginBundles } },
}))
const coreHandlers = (await import('@lucky/api-server/rpc/core.js')).handlers
const pluginsList = coreHandlers['plugins.list'] as unknown as () => {
  plugins: Array<{ id: string; enabled: boolean }>
  root: string
  builtins: Array<{ id: string }>
}
const pluginsListResult = pluginsList()
assert.equal(pluginsListResult.plugins.length, pluginCount)
assert.equal(pluginsListResult.root, pluginProfileRoot)

describe('plugins', () => {
  bench('plugins.list (30 installed)', () => {
    const result = pluginsList()
    assert.equal(result.plugins.length, pluginCount)
  }, fixed(20))
})

// ── Gateway status + logs ──────────────────────────────────────────────────

const gatewayPkg = await import('@lucky/gateway')
const benchGatewayLog = gatewayPkg.gatewayLogger('bench-gateway')
const savedConsole = { log: console.log, warn: console.warn, error: console.error, debug: console.debug }
console.log = () => undefined
console.warn = () => undefined
console.error = () => undefined
console.debug = () => undefined
try {
  for (let i = 0; i < 250; i++) {
    benchGatewayLog.info({ platform: i % 2 === 0 ? 'telegram' : 'discord', chatId: `chat-${i}`, ok: true }, `gateway bench entry ${i} ${'x'.repeat(40)}`)
  }
} finally {
  Object.assign(console, savedConsole)
}
const gatewayEngine = gatewayPkg.createGateway({
  createSession: () => Promise.resolve('gateway-sess'),
  turn: () => Promise.resolve({ sessionId: 'gateway-sess', reply: '' }),
  lastActivity: () => Promise.resolve(null),
  resolveCredential: () => Promise.resolve(null),
  describeCredential: () => Promise.resolve({ configured: false }),
  setCredential: () => Promise.resolve(),
})
const orgHandlers = (await import('@lucky/api-server/rpc/org.js')).handlers
const gatewayStatusHandler = orgHandlers['gateway.status'] as unknown as () => Promise<{
  available: boolean
  platforms: unknown[]
  logs: unknown[]
}>
const gatewayLogsHandler = orgHandlers['gateway.logs'] as unknown as () => Promise<{ logs: unknown[] }>
const gatewayCtx = { get: (name: string) => (name === 'gateway' ? gatewayEngine : undefined) }
activeAgentCtx = gatewayCtx
assert.equal((await gatewayStatusHandler()).available, true)
assert.equal((await gatewayLogsHandler()).logs.length, 200)

describe('gateway', () => {
  bench('gateway.status snapshot (100 logs)', async () => {
    const status = await gatewayStatusHandler()
    assert.equal(status.logs.length, 100)
  }, { ...warmed(500), setup: () => { activeAgentCtx = gatewayCtx } })

  bench('gateway.logs (200 logs)', async () => {
    const result = await gatewayLogsHandler()
    assert.equal(result.logs.length, 200)
  }, { ...warmed(500), setup: () => { activeAgentCtx = gatewayCtx } })
})
