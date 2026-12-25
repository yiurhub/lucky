/** Repeatable in-process hot-path benchmark. Every run uses a throwaway home
 *  directory and ephemeral localhost sockets — never the real ~/.lucky or the
 *  shared 14521 port. Run with:
 *    node --import tsx scripts/bench/hotpaths.mts
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest, Agent as HttpAgent, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = join(import.meta.dirname, '..', '..')
const tempHome = mkdtempSync(join(tmpdir(), 'lucky-bench-'))
process.env.USERPROFILE = tempHome
process.env.HOME = tempHome
process.env.XDG_CONFIG_HOME = join(tempHome, '.config')

const importSrc = (rel: string): Promise<any> => import(pathToFileURL(join(root, rel)).href)
const importPkg = (spec: string): Promise<any> => import(spec)

const fmt = (ms: number): string => `${ms.toFixed(3)} ms`
const usPer = (ms: number, n: number): string => `${((ms * 1000) / n).toFixed(2)} us/op`

interface Sample {
  name: string
  iterations: number
  totalMs: number
  perOpUs: number
  note?: string
}

const samples: Sample[] = []

function record(name: string, iterations: number, totalMs: number, note?: string): void {
  const sample: Sample = {
    name,
    iterations,
    totalMs,
    perOpUs: (totalMs * 1000) / Math.max(1, iterations),
    ...(note === undefined ? {} : { note }),
  }
  samples.push(sample)
  console.log(
    `${name.padEnd(42)} ${fmt(totalMs).padStart(12)}  ${usPer(totalMs, iterations).padStart(14)}${note === undefined ? '' : `  (${note})`}`,
  )
}

async function timeLoop(
  name: string,
  iterations: number,
  fn: (i: number) => unknown,
  warmup = Math.min(20, Math.max(2, Math.floor(iterations / 10))),
): Promise<number> {
  for (let i = 0; i < warmup; i++) await fn(i)
  const start = performance.now()
  for (let i = 0; i < iterations; i++) await fn(i)
  const ms = performance.now() - start
  record(name, iterations, ms)
  return ms
}

// ── Usage ──────────────────────────────────────────────────────────────────

async function benchUsage(): Promise<void> {
  console.log('\n[usage]')
  const { writeUsageRow } = await importPkg('@lucky/usage/store.js')
  const { usageMethods } = await importSrc('packages/api/server/src/rpc/usage.ts')
  const { readUsageRows } = await importPkg('@lucky/usage/read.js')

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

  const cold: number[] = []
  for (const days of [30, 29, 28, 27, 26]) {
    const start = performance.now()
    const result = usageMethods.aggregate({ days })
    cold.push(performance.now() - start)
    assert.equal(result.all.totalMessages, totalRows)
    assert.equal(result.bySession.length, sessions)
  }
  cold.sort((a, b) => a - b)
  const coldMedian = cold[Math.floor(cold.length / 2)]
  record('usage.aggregate cold (5000 rows/40 sessions)', 1, coldMedian, 'median of 5 cold windows')

  const foldOnly: number[] = []
  const localWindowStart = (days: number): number => {
    const clock = new Date()
    const todayStart = new Date(clock.getFullYear(), clock.getMonth(), clock.getDate()).getTime()
    return todayStart - (days - 1) * dayMs
  }
  for (const days of [35, 34, 33, 32, 31]) {
    readUsageRows({ from: localWindowStart(days), to: Date.now() })
    const start = performance.now()
    usageMethods.aggregate({ days })
    foldOnly.push(performance.now() - start)
  }
  foldOnly.sort((a, b) => a - b)
  record('usage.aggregate fold only (rows pre-warmed)', 1, foldOnly[Math.floor(foldOnly.length / 2)], 'median of 5 rows-warm folds')

  await timeLoop('usage.aggregate warm', 200, () => usageMethods.aggregate({ days: 30 }))
  const sessionCold = performance.now()
  const sess = usageMethods.session({ id: 's-3', days: 30 })
  record('usage.session cold', 1, performance.now() - sessionCold)
  assert.equal(sess.totalMessages, totalRows / sessions)
  await timeLoop('usage.session warm', 50, () => usageMethods.session({ id: 's-3', days: 30 }))
  await timeLoop('usage.providerStats warm', 100, () => usageMethods.providerStats({ startDate: now - 20 * dayMs, endDate: now + 1000 }))
  await timeLoop('usage.modelStats warm', 100, () => usageMethods.modelStats({ startDate: now - 20 * dayMs, endDate: now + 1000 }))
  await timeLoop('usage.trends warm', 100, () => usageMethods.trends({ startDate: now - 20 * dayMs, endDate: now + 1000 }))
  await timeLoop('usage.requestLogs warm', 50, () => usageMethods.requestLogs({ page: 0, pageSize: 20, startDate: now - 20 * dayMs, endDate: now + 1000 }))
  const readCold = performance.now()
  readUsageRows({ from: now - 21 * dayMs, to: now + 1000 })
  record('usage.readUsageRows cold window', 1, performance.now() - readCold)
  await timeLoop('usage.readUsageRows warm', 200, () => readUsageRows({ from: now - 21 * dayMs, to: now + 1000 }))
}

// ── Providers ──────────────────────────────────────────────────────────────

function makePresets(source: string, count: number): any[] {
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

function makeIcons(source: string, count: number): any[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${source}-icon-${i}`,
    name: `${source} Icon ${i}`,
    keywords: [`${source}`, `icon-${i}`],
  }))
}

async function benchProviders(): Promise<{ dispatch: () => Promise<void> }> {
  console.log('\n[providers]')
  const registry = await importPkg('@lucky/registry')
  const providersPkg = await importPkg('@lucky/providers')
  const { handlers } = await importSrc('packages/api/server/src/rpc/handlers.ts')

  const providersCount = 60
  const modelsPer = 12
  const rows = Array.from({ length: providersCount }, (_, i) => ({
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
  let watchListener: ((next: any[]) => void) | undefined
  const fakeSvc = {
    list: async () => rows,
    add: async () => undefined,
    update: async () => undefined,
    remove: async () => undefined,
    setApiKey: async () => undefined,
    watch: (listener: (next: any[]) => void) => {
      watchListener = listener
      return () => undefined
    },
  }
  const fakeCtx: any = {
    providers: fakeSvc,
    agentDefaultModel: { currentSelection: () => ({ provider: 'provider-0', model: 'model-0-0' }) },
  }
  await providersPkg.initProvidersBridge(async () => fakeCtx)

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
  let presetsA = makePresets('bench-a', 150)
  let presetsB = makePresets('bench-b', 150)
  let iconsA = makeIcons('bench-a', 120)
  let iconsB = makeIcons('bench-b', 120)
  const usageConfigA = { templates: [], defaults: {}, codingPlans: [], balances: [], strings: {}, tierLabels: {}, note: 'a' }
  adapterA.presets = () => presetsA
  adapterA.icons = () => iconsA
  adapterB.presets = () => presetsB
  adapterB.icons = () => iconsB
  const offA = registry.registerRegistryAdapter(adapterA)
  const offB = registry.registerRegistryAdapter(adapterB)

  const listProviders = handlers['providers.listProviders']
  const providerPresets = handlers['providers.providerPresets']
  const providerIcons = handlers['providers.providerIcons']
  const providerUsageConfig = handlers['providers.providerUsageConfig']

  const listed = await listProviders({})
  assert.equal(listed.providers.length, providersCount)
  assert.equal(listed.defaultModel, 'provider-0/model-0-0')
  assert.ok(listed.providers[0].iconUrl?.includes('/media/providers/bench-a/'))
  assert.ok(listed.providers[30].iconUrl?.includes('/media/providers/bench-b/'))

  const presetResult = await providerPresets({})
  assert.equal(presetResult.presets.length, 300)
  assert.ok(presetResult.presets[0].iconUrl?.includes('/media/providers/bench-a/'))
  const iconsResult = await providerIcons({})
  assert.equal(iconsResult.icons.length, 240)
  assert.equal(iconsResult.icons[0].iconUrl, '/media/providers/bench-a/bench-a-icon-0')
  assert.equal(providerUsageConfig({})?.note, 'a')

  await timeLoop('providers.listProviders warm', 200, () => listProviders({}))
  await timeLoop('providers.providerPresets warm', 300, () => providerPresets({}))
  await timeLoop('providers.providerIcons warm', 300, () => providerIcons({}))
  await timeLoop('providers.providerUsageConfig warm', 500, () => providerUsageConfig({}))

  // Cache invalidation: the source rebuilds its arrays / emits store rows.
  presetsA = [...presetsA, ...makePresets('bench-a-extra', 1)]
  const refreshed = await providerPresets({})
  assert.equal(refreshed.presets.length, 301)
  const nextRows = [...rows, { ...rows[0], id: 'provider-new', displayName: 'Provider New', icon: 'bench-a-icon-1' }]
  watchListener?.(nextRows)
  const refreshedList = await listProviders({})
  assert.equal(refreshedList.providers.length, providersCount + 1)
  assert.ok(refreshedList.providers.some((p: any) => p.id === 'provider-new'))

  offA()
  offB()

  const { dispatchRpc } = await importSrc('packages/api/server/src/rpc/index.ts')
  const body = JSON.stringify({ rpcId: 'bench-rpc', payload: { args: { input: {} } } })
  const dispatch = async (): Promise<void> => {
    const request = new Request('http://127.0.0.1/api/providers/providerUsageConfig', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
    const response = await dispatchRpc(request)
    assert.equal(response.status, 200)
    const json = await response.json() as any
    assert.equal(json.type, 'server-response')
    assert.equal(json.result.ok, true)
  }
  await timeLoop('rpc.dispatchRpc providerUsageConfig', 1000, dispatch)

  // The real Node HTTP route path (mirrors server.ts's rpcRoutes handler).
  const httpModule = await importSrc('packages/api/server/src/http.ts')
  const rpcModule = await importSrc('packages/api/server/src/rpc/index.ts')
  const httpServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const ctx = { req, res, url, pathname: url.pathname, params: {}, signal: new AbortController().signal }
    const fail = (): void => {
      if (!res.headersSent) res.statusCode = 500
      if (!res.writableEnded) res.end()
    }
    if (typeof rpcModule.handleRpcRequest === 'function') {
      void rpcModule.handleRpcRequest(ctx).catch(fail)
    } else {
      void (async () => {
        await httpModule.sendWebResponse(res, await rpcModule.dispatchRpc(await httpModule.toWebRequest(ctx)))
      })().catch(fail)
    }
  })
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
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
  await timeLoop('rpc.http roundtrip providerUsageConfig', 300, post)
  agent.destroy()
  await new Promise<void>((resolve) => httpServer.close(() => resolve()))
  return { dispatch }
}

// ── WebSocket fan-out ──────────────────────────────────────────────────────

async function benchWs(): Promise<void> {
  console.log('\n[ws-events]')
  const { WebSocket } = await importPkg('ws')
  const { bus } = await importPkg('@lucky/events')
  const { attachEventsWebSocket } = await importSrc('packages/api/server/src/ws-events.ts')

  const server: Server = createServer((_req, res) => {
    res.statusCode = 404
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address !== null && typeof address === 'object')
  const port = address.port
  attachEventsWebSocket(server)

  interface Client {
    ws: any
    sessionId: string | null
    received: Array<{ seq?: number; type?: string }>
  }
  const clients: Client[] = []
  const connect = (sessionId: string | null): Promise<Client> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${sessionId === null ? '' : `?sessionId=${encodeURIComponent(sessionId)}`}`)
      const client: Client = { ws, sessionId, received: [] }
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
  const sessions = 16
  for (let i = 0; i < totalClients; i++) {
    clients.push(await connect(`s-${i % sessions}`))
  }
  const text = 'x'.repeat(180)

  const waitForCounts = (expected: number[], timeoutMs = 15000): Promise<number> => new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const tick = (): void => {
      if (clients.every((c, i) => c.received.length >= expected[i])) {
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

  // Broadcast fan-out: 200 events, each delivered to all 64 clients.
  const broadcasts = 200
  for (const c of clients) c.received.length = 0
  let receivedAt = 0
  const broadcastDone = waitForCounts(clients.map(() => broadcasts))
  const started = performance.now()
  for (let seq = 0; seq < broadcasts; seq++) {
    bus.emit('bench:tick', { seq, text })
  }
  const broadcastEmitMs = performance.now() - started
  receivedAt = await broadcastDone
  const broadcastMs = receivedAt - started
  record('ws.broadcast emit (200 events x 64)', broadcasts * clients.length, broadcastEmitMs, `${((broadcastEmitMs / broadcasts) * 1000).toFixed(1)} us/event`)
  record('ws.broadcast 200 events x 64 clients', broadcasts * clients.length, broadcastMs, `${((broadcastMs / broadcasts) * 1000).toFixed(1)} us/event`)
  for (const c of clients) {
    assert.equal(c.received.length, broadcasts)
    for (let i = 0; i < broadcasts; i++) assert.equal(c.received[i].seq, i)
  }

  // Session-filtered fan-out: 1600 events, each affects 4 clients of one session.
  const filtered = 1600
  for (const c of clients) c.received.length = 0
  const expected = clients.map(c => {
    let n = 0
    for (let seq = 0; seq < filtered; seq++) if (c.sessionId === `s-${seq % sessions}`) n++
    return n
  })
  const filterDone = waitForCounts(expected)
  const filterStart = performance.now()
  for (let seq = 0; seq < filtered; seq++) {
    bus.emit('bench:tick', { seq, text, sessionId: `s-${seq % sessions}` })
  }
  const filterEmitMs = performance.now() - filterStart
  const filterMs = (await filterDone) - filterStart
  record('ws.filtered emit (1600 events x 64)', filtered * clients.length, filterEmitMs, `${((filterEmitMs / filtered) * 1000).toFixed(1)} us/event`)
  record('ws.filtered 1600 events x 64 clients', filtered * clients.length, filterMs, `${((filterMs / filtered) * 1000).toFixed(1)} us/event`)
  for (const [i, c] of clients.entries()) {
    assert.equal(c.received.length, expected[i])
    let last = -1
    for (const ev of c.received) {
      assert.ok(typeof ev.seq === 'number' && ev.seq > last)
      last = ev.seq
    }
  }

  for (const c of clients) c.ws.close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

// ── Skill store list + dir-meta cache ──────────────────────────────────────

async function benchSkillStore(): Promise<void> {
  console.log('\n[skillStore]')
  const skillsRoot = join(tempHome, '.lucky', 'skills')
  const skillCount = 80
  const summaries: any[] = []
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

  const { Context } = await importPkg('@deepseek-ai/cordis')
  const skillPlugin = await importSrc('plugins/lucky-skill/src/index.ts')
  const ctx: any = new Context()
  const fakeSkills = {
    list: async () => summaries,
    get: async (name: string) => {
      const hit = summaries.find(s => s.name === name)
      return hit === undefined ? undefined : { ...hit, content: 'body' }
    },
  }
  ctx.provide('skills', fakeSkills)
  ctx.provide('agentPresets', {
    acquireScope: async () => ({ key: {}, [Symbol.asyncDispose]: async () => undefined }),
  })
  ctx.plugin = () => undefined
  await skillPlugin.apply(ctx, {})
  const store = ctx.get('skillStore')
  assert.ok(store)

  const coldStart = performance.now()
  const first = await store.list()
  record('skillStore.list cold (80 dirs)', 1, performance.now() - coldStart)
  assert.equal(first.length, skillCount)
  assert.equal(first[0].source, 'bench/owner/skill')
  assert.equal(first[1].installedAt > 0, true)

  await timeLoop('skillStore.list warm (dir-meta cache)', 200, () => store.list())

  // Cache invalidation on the registry's change event.
  writeFileSync(join(skillsRoot, 'skill-0', '.skill-source.json'), JSON.stringify({ source: 'changed/source', installedAt: 4242 }))
  ctx.emit('skills/change')
  const afterChange = await store.list()
  assert.equal(afterChange[0].source, 'changed/source')
  assert.equal(afterChange[0].installedAt, 4242)
}

// ── Client runtime helpers ────────────────────────────────────────────────

async function benchClientHelpers(): Promise<void> {
  console.log('\n[client-runtime]')
  const storage = new Map<string, string>([['lucky:baseUrl', 'http://127.0.0.1:43210/']])
  const g = globalThis as any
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
  const settings = await importSrc('packages/client/runtime/src/stores/client-settings.ts')
  const base = await importSrc('packages/client/runtime/src/apis/base.ts')
  const events = await importSrc('packages/client/runtime/src/apis/events.ts')
  settings.setActiveSession('main')

  assert.equal(await base.getBackendUrl(), 'http://127.0.0.1:43210')
  assert.equal(await base.windowSessionId(), 'main')
  assert.equal(await events.eventsSocketUrl(), 'ws://127.0.0.1:43210/ws?sessionId=main')

  await timeLoop('client.getBackendUrl', 5000, () => base.getBackendUrl())
  await timeLoop('client.windowSessionId', 5000, () => base.windowSessionId())
  await timeLoop('client.eventsSocketUrl', 3000, () => events.eventsSocketUrl())

  // Cache invalidation: a base-URL write and a window query change both apply.
  await settings.updateSettings({ baseUrl: 'http://127.0.0.1:5555/' })
  assert.equal(await base.getBackendUrl(), 'http://127.0.0.1:5555')
  g.location.search = '?agent=helper'
  assert.equal(await base.windowSessionId(), 'helper')
  g.location.search = '?agent=main'
  assert.equal(await base.windowSessionId(), 'main')
}

async function main(): Promise<void> {
  const only = process.argv[2]
  try {
    if (only === undefined || only === 'usage') await benchUsage()
    if (only === undefined || only === 'providers') await benchProviders()
    if (only === undefined || only === 'ws') await benchWs()
    if (only === undefined || only === 'skill') await benchSkillStore()
    if (only === undefined || only === 'client') await benchClientHelpers()
    console.log('\n[summary]')
    for (const s of samples) {
      console.log(`${s.name.padEnd(42)} ${s.perOpUs.toFixed(2).padStart(12)} us/op${s.note === undefined ? '' : `  (${s.note})`}`)
    }
  } finally {
    try {
      rmSync(tempHome, { recursive: true, force: true })
    } catch {
      // Windows keeps SQLite handles open until process exit; the temp dir is disposable.
    }
  }
}

await main()
