// dsh provider adapter: shipped DeepSeek routes resolve endpoint and key
// reference through dsh's deepseekAuth service, and the account route answers
// usage through dsh's deepseekAccount balance read.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { AgentProviderUsageRequest, AgentProvidersService } from '@lucky/agent-contract'
import * as plugin from '@lucky/dsh-providers'
import type { AccountBalanceOutcome } from '@lucky/dsh-providers/account-usage.js'

interface SettingsDescriptor {
  ns: string
  value?: unknown
}

interface HarnessOptions {
  descriptors?: SettingsDescriptor[]
  auth?: boolean
  account?: boolean
}

function createHarness(options: HarnessOptions = {}) {
  const raw = new Context()
  const ctx = raw as unknown as {
    provide(name: string, value: unknown): void
    get(name: string): unknown
    on(event: string, cb: (...args: unknown[]) => void): () => void
  }
  const resolveRefs: string[] = []
  const authRequests: unknown[] = []
  const balanceClients: Array<{ version: string; locale: string; timezoneOffsetSeconds: number }> = []
  let outcome: AccountBalanceOutcome = { status: 'ready', value: [], bonusWallets: [] }
  let balanceError: Error | undefined

  ctx.provide('settings', {
    describe: () => [{ ns: 'llm-pi-ai', value: { providers: {} } }, ...(options.descriptors ?? [])],
    mutate: async () => {},
    configure: () => () => {},
  })
  ctx.provide('credentials', {
    resolve: async (ref: unknown) => {
      resolveRefs.push(String(ref))
      return String(ref) === 'DEEPSEEK_API_KEY' ? { value: 'sk-dsh' } : undefined
    },
  })
  ctx.provide('llm', {
    listProviders: () => [
      { id: 'deepseek-official', name: 'DeepSeek API' },
      { id: 'deepseek-account', name: 'DeepSeek Account' },
    ],
    listConfigurableProviders: () => [
      { provider: 'deepseek-official', displayName: 'DeepSeek API', settingsNs: 'llm-deepseek', settingsPath: [] },
      { provider: 'deepseek-account', displayName: 'DeepSeek Account', settingsNs: 'llm-deepseek-account', settingsPath: [] },
    ],
    listModels: async (id: string) => [{ id: `${id}-model`, name: 'Model', inputModalities: ['text'] }],
  })
  if (options.auth !== false) {
    ctx.provide('deepseekAuth', {
      routeKind: (route: string | undefined) =>
        route === 'deepseek-official' ? 'api-key' : route === 'deepseek-account' ? 'account' : undefined,
      candidates: (request: { billing?: string }) => {
        authRequests.push(request)
        if (request.billing === 'api-key') {
          return [{ endpoint: 'https://api.deepseek.com/user/balance', reference: 'DEEPSEEK_API_KEY' }]
        }
        return [{ endpoint: 'https://api.deepseek.com/user/balance' }]
      },
    })
  }
  if (options.account !== false) {
    ctx.provide('deepseekAccount', {
      getBalance: async (client: { version: string; locale: string; timezoneOffsetSeconds: number }) => {
        balanceClients.push(client)
        if (balanceError !== undefined) throw balanceError
        return outcome
      },
    })
  }

  plugin.apply(raw as never, { extras: { get: () => ({}) } } as never)
  const providers = ctx.get('providers') as AgentProvidersService
  const queryUsage = (request: AgentProviderUsageRequest) => {
    assert.ok(providers.queryUsage)
    return providers.queryUsage(request)
  }

  return {
    providers,
    queryUsage,
    resolveRefs,
    authRequests,
    balanceClients,
    setOutcome: (next: AccountBalanceOutcome): void => { outcome = next },
    setBalanceError: (error: Error | undefined): void => { balanceError = error },
  }
}

void test('shipped DeepSeek routes resolve endpoint and key reference through dsh auth', async () => {
  const h = createHarness()
  const rows = await h.providers.list()
  const official = rows.find(row => row.id === 'deepseek-official')
  const account = rows.find(row => row.id === 'deepseek-account')

  assert.equal(official?.baseUrl, 'https://api.deepseek.com')
  assert.equal(official?.apiKey, 'sk-dsh')
  assert.equal(official?.readOnly, true)
  assert.equal(official?.models.length, 1)
  assert.equal(account?.baseUrl, 'https://api.deepseek.com')
  assert.equal(account?.apiKey, '')
  assert.deepEqual(h.resolveRefs, ['DEEPSEEK_API_KEY'])
  assert.deepEqual(h.authRequests, [
    { consumer: 'lucky-providers', accepts: ['api-key'], billing: 'api-key', destination: { path: '/' } },
    { consumer: 'lucky-providers', accepts: ['account'], billing: 'account', destination: { path: '/' } },
  ])
})

void test('explicit route settings win over auth facts', async () => {
  const h = createHarness({
    descriptors: [{
      ns: 'llm-deepseek',
      value: { baseURL: 'https://proxy.example.com/anthropic', apiKeyEnv: 'CUSTOM_KEY' },
    }],
  })
  const official = (await h.providers.list()).find(row => row.id === 'deepseek-official')
  assert.equal(official?.baseUrl, 'https://proxy.example.com/anthropic')
  assert.equal(official?.apiKey, '')
  assert.deepEqual(h.resolveRefs, ['CUSTOM_KEY'])
})

void test('missing dsh auth and account services fall back cleanly', async () => {
  const noAuth = createHarness({ auth: false })
  const rows = await noAuth.providers.list()
  assert.equal(rows.find(row => row.id === 'deepseek-official')?.baseUrl, '')
  assert.equal(rows.find(row => row.id === 'deepseek-account')?.apiKey, '')
  assert.deepEqual(noAuth.authRequests, [])

  const noAccount = createHarness({ account: false })
  assert.equal(await noAccount.queryUsage({
    id: 'deepseek-account',
    baseUrl: 'https://api.deepseek.com',
    apiKey: '',
  }), undefined)
})

void test('account usage answers through dsh account service with client metadata', async () => {
  const h = createHarness()
  h.setOutcome({
    status: 'ready',
    value: [{ currency: 'CNY', balance: '12.50' }],
    bonusWallets: [{ currency: 'USD', balance: '3' }],
  })
  const result = await h.queryUsage({
    id: 'deepseek-account',
    baseUrl: 'https://api.deepseek.com',
    apiKey: '',
  })
  assert.equal(result?.success, true)
  assert.deepEqual(result?.data, [
    {
      planName: 'CNY',
      remaining: 12.5,
      total: null,
      used: null,
      unit: 'CNY',
      isValid: true,
      invalidMessage: null,
      extra: null,
    },
    {
      planName: 'USD 赠送',
      remaining: 3,
      total: null,
      used: null,
      unit: 'USD',
      isValid: true,
      invalidMessage: null,
      extra: null,
    },
  ])
  const client = h.balanceClients[0]
  assert.ok(client)
  assert.match(client.version, /^\d+\.\d+\.\d+/u)
  assert.notEqual(client.version, '0.0.0')
  assert.ok(client.locale.length > 0)
  assert.equal(client.timezoneOffsetSeconds, -new Date().getTimezoneOffset() * 60)
})

void test('non-account routes defer to the provider sources', async () => {
  const h = createHarness()
  assert.equal(await h.queryUsage({
    id: 'deepseek-official',
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'sk-dsh',
  }), undefined)
  assert.equal(h.balanceClients.length, 0)
})

void test('signed-out, failed and throwing account reads stay failures', async () => {
  const h = createHarness()
  const request = { id: 'deepseek-account', baseUrl: 'https://api.deepseek.com', apiKey: '' }

  h.setOutcome(null)
  assert.deepEqual(await h.queryUsage(request), {
    success: false,
    error: 'DeepSeek account is not signed in',
  })
  h.setOutcome({ status: 'failed' })
  assert.deepEqual(await h.queryUsage(request), {
    success: false,
    error: 'Account balance query failed',
  })
  h.setBalanceError(new Error('credential store unreadable'))
  assert.deepEqual(await h.queryUsage(request), {
    success: false,
    error: 'credential store unreadable',
  })
})
