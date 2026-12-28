import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import {
  accountClientMetadata,
  mapAccountBalance,
  routeFactsFromAuth,
  routeFactsFromCandidate,
  type DeepSeekAuth,
} from '@lucky/dsh-providers/account-usage.js'

describe('mapAccountBalance', () => {
  it('maps signed-out reads to a failure, never zero', () => {
    expect(mapAccountBalance(null)).toEqual({ success: false, error: 'DeepSeek account is not signed in' })
  })

  it('maps a failed platform read to a failure', () => {
    expect(mapAccountBalance({ status: 'failed' })).toEqual({ success: false, error: 'Account balance query failed' })
  })

  it('maps recharge and bonus wallets into usage rows', () => {
    const result = mapAccountBalance({
      status: 'ready',
      value: [{ currency: 'CNY', balance: '12.50' }],
      bonusWallets: [{ currency: 'CNY', balance: '3' }],
    })
    expect(result.success).toBe(true)
    expect(result.data).toEqual([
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
        planName: 'CNY 赠送',
        remaining: 3,
        total: null,
        used: null,
        unit: 'CNY',
        isValid: true,
        invalidMessage: null,
        extra: null,
      },
    ])
  })

  it('treats an empty ready wallet list as a failure', () => {
    expect(mapAccountBalance({ status: 'ready', value: [], bonusWallets: [] })).toEqual({
      success: false,
      error: 'Account has no wallet balance',
    })
  })
})

describe('routeFactsFromCandidate', () => {
  it('reduces the DeepSeek auth endpoint to its origin and keeps the key reference', () => {
    expect(routeFactsFromCandidate({
      endpoint: 'https://api.deepseek.com/user/balance',
      reference: 'DEEPSEEK_API_KEY',
    })).toEqual({ baseUrl: 'https://api.deepseek.com', reference: 'DEEPSEEK_API_KEY' })
  })

  it('returns an empty fact set without an endpoint', () => {
    expect(routeFactsFromCandidate({})).toEqual({})
    expect(routeFactsFromCandidate(undefined)).toEqual({})
    expect(routeFactsFromCandidate({ endpoint: 'not a url' })).toEqual({})
  })
})

describe('routeFactsFromAuth', () => {
  const auth = (overrides: Partial<DeepSeekAuth> = {}): DeepSeekAuth => ({
    routeKind: route => route === 'deepseek-official' ? 'api-key' : route === 'deepseek-account' ? 'account' : undefined,
    candidates: request => request.billing === 'api-key'
      ? [{ endpoint: 'https://api.deepseek.com/user/balance', reference: 'DEEPSEEK_API_KEY' }]
      : [{ endpoint: 'https://api.deepseek.com/user/balance' }],
    ...overrides,
  })

  it('reads the deployment origin and reference of each connected kind', () => {
    expect(routeFactsFromAuth(auth(), 'deepseek-official')).toEqual({
      baseUrl: 'https://api.deepseek.com',
      reference: 'DEEPSEEK_API_KEY',
    })
    expect(routeFactsFromAuth(auth(), 'deepseek-account')).toEqual({ baseUrl: 'https://api.deepseek.com' })
  })

  it('asks only for the route kind it resolves', () => {
    const asks: unknown[] = []
    const base = auth()
    const facts = routeFactsFromAuth({
      routeKind: base.routeKind,
      candidates: (request) => {
        asks.push(request)
        return base.candidates(request)
      },
    }, 'deepseek-official')
    expect(facts.baseUrl).toBe('https://api.deepseek.com')
    expect(asks).toEqual([{
      consumer: 'lucky-providers',
      accepts: ['api-key'],
      billing: 'api-key',
      destination: { path: '/' },
    }])
  })

  it('defers for routes no dsh auth kind owns', () => {
    expect(routeFactsFromAuth(undefined, 'deepseek-official')).toEqual({})
    expect(routeFactsFromAuth(auth(), 'llm-pi-ai-provider')).toEqual({})
  })

  it('drops unresolved candidates and containment errors', () => {
    expect(routeFactsFromAuth(auth({
      candidates: () => [{ kind: 'api-key', unresolved: 'deployment', error: new Error('bad deployment') }],
    }), 'deepseek-official')).toEqual({})
    expect(routeFactsFromAuth(auth({
      candidates: () => { throw new Error('deployment invalid') },
    }), 'deepseek-official')).toEqual({})
  })
})

describe('accountClientMetadata', () => {
  it('reports the installed dsh version, runtime locale and UTC offset east', () => {
    const metadata = accountClientMetadata()
    const pkg = createRequire(import.meta.url)('@deepseek-ai/dsh-llm-pi-ai/package.json') as { version: string }
    expect(metadata.version).toBe(pkg.version)
    expect(metadata.version).not.toBe('0.0.0')
    expect(metadata.locale.length).toBeGreaterThan(0)
    expect(metadata.timezoneOffsetSeconds).toBe(-new Date().getTimezoneOffset() * 60)
  })
})
