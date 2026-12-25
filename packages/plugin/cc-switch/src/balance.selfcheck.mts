// Self-check for the balance port (cc-switch `services/balance.rs`).
// Run from apps/server:  pnpm selfcheck
//
// The live queries need real vendor keys; what is pinned here is everything
// that can be wrong without one — detection, and the parsers against captured
// response shapes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UsageDetector } from '@lucky/providers/usage-types.js'
import {
  detectBalanceProvider,
  getBalance,
  parseDeepSeekBalance,
  parseNovitaBalance,
  parseNumber,
  parseOpenRouterCredits,
  parseSiliconFlowBalance,
  parseStepFunBalance,
} from './balance.js'

/** Detector fixtures shaped like cc-switch's extracted table. */
const BALANCE_DETECTORS: UsageDetector[] = [
  { id: 'deepseek', label: 'DeepSeek', pattern: { source: 'api\\.deepseek\\.com', flags: 'i' } },
  { id: 'stepfun', label: 'StepFun', pattern: { source: 'api\\.stepfun\\.(?:ai|com)', flags: 'i' } },
  { id: 'siliconflow', label: 'SiliconFlow', pattern: { source: 'api\\.siliconflow\\.(?:cn|com)', flags: 'i' } },
  { id: 'openrouter', label: 'OpenRouter', pattern: { source: 'openrouter\\.ai', flags: 'i' } },
  { id: 'novita', label: 'Novita AI', pattern: { source: 'api\\.novita\\.ai', flags: 'i' } },
  { id: 'mimo', label: 'Xiaomi MiMo', pattern: { source: 'api\\.xiaomimimo\\.com', flags: 'i' } },
  {
    id: '88api',
    label: '88API',
    pattern: { source: '^https://(?:[\\w-]+\\.)*88api\\.(?:ai|net)', flags: 'i' },
    enabledByDefault: true,
  },
]

void test('detection follows the base URL, in cc-switch order', () => {
  assert.equal(detectBalanceProvider('https://api.deepseek.com', BALANCE_DETECTORS), 'deepseek')
  assert.equal(detectBalanceProvider('https://API.DeepSeek.com/v1', BALANCE_DETECTORS), 'deepseek')
  assert.equal(detectBalanceProvider('https://api.stepfun.com/v1', BALANCE_DETECTORS), 'stepfun')
  assert.equal(detectBalanceProvider('https://api.stepfun.ai', BALANCE_DETECTORS), 'stepfun')
  assert.equal(detectBalanceProvider('https://api.siliconflow.cn/v1', BALANCE_DETECTORS), 'siliconflow')
  assert.equal(detectBalanceProvider('https://api.siliconflow.com/v1', BALANCE_DETECTORS), 'siliconflow')
  assert.equal(detectBalanceProvider('https://openrouter.ai/api/v1', BALANCE_DETECTORS), 'openrouter')
  assert.equal(detectBalanceProvider('https://api.novita.ai/v3', BALANCE_DETECTORS), 'novita')
  assert.equal(detectBalanceProvider('https://api.xiaomimimo.com/v1', BALANCE_DETECTORS), 'mimo')
  assert.equal(detectBalanceProvider('https://api.example.com', BALANCE_DETECTORS), null)
})

void test('detected vendors without a ported query fail deterministically', async () => {
  const result = await getBalance('https://api.xiaomimimo.com/v1', 'sk-x', BALANCE_DETECTORS)
  assert.equal(result.success, false)
  assert.equal(result.error, 'Unsupported balance provider: mimo')
  const missing = await getBalance('https://api.deepseek.com', '   ', BALANCE_DETECTORS)
  assert.equal(missing.success, false)
  assert.equal(missing.error, 'API key is empty')
})

void test('parseNumber reads numbers and numeric strings, not blanks', () => {
  assert.equal(parseNumber({ v: 12.5 }, 'v'), 12.5)
  assert.equal(parseNumber({ v: '12.5' }, 'v'), 12.5)
  assert.equal(parseNumber({ v: '' }, 'v'), undefined)
  assert.equal(parseNumber({ v: 'abc' }, 'v'), undefined)
  assert.equal(parseNumber({}, 'v'), undefined)
})

void test('DeepSeek reports one row per currency', () => {
  const result = parseDeepSeekBalance({
    is_available: true,
    balance_infos: [
      { currency: 'CNY', total_balance: '110.00' },
      { currency: 'USD', total_balance: 3.5 },
    ],
  })
  assert.equal(result.success, true)
  assert.equal(result.data?.length, 2)
  assert.deepEqual(result.data?.[0], {
    planName: 'CNY',
    remaining: 110,
    total: null,
    used: null,
    unit: 'CNY',
    isValid: true,
    invalidMessage: null,
    extra: null,
  })
  assert.equal(result.data?.[1]?.remaining, 3.5)
})

void test('DeepSeek marks an exhausted account invalid', () => {
  const result = parseDeepSeekBalance({ is_available: false, balance_infos: [{ currency: 'USD', total_balance: 0 }] })
  assert.equal(result.data?.[0]?.isValid, false)
  assert.equal(result.data?.[0]?.invalidMessage, 'Insufficient balance')
})

void test('an empty row set is no data at all', () => {
  assert.equal(parseDeepSeekBalance({ is_available: true, balance_infos: [] }).data, undefined)
  assert.equal(parseDeepSeekBalance({}).data, undefined)
})

void test('StepFun reads balance, defaulting to zero', () => {
  assert.equal(parseStepFunBalance({ balance: 42.5 }).data?.[0]?.remaining, 42.5)
  assert.equal(parseStepFunBalance({}).data?.[0]?.remaining, 0)
  assert.equal(parseStepFunBalance({}).data?.[0]?.unit, 'CNY')
})

void test('SiliconFlow needs its data envelope', () => {
  const cn = parseSiliconFlowBalance({ data: { totalBalance: 88.8 } }, true)
  assert.equal(cn.data?.[0]?.remaining, 88.8)
  assert.equal(cn.data?.[0]?.unit, 'CNY')
  assert.equal(cn.data?.[0]?.planName, 'SiliconFlow')

  const en = parseSiliconFlowBalance({ data: { totalBalance: 8.8 } }, false)
  assert.equal(en.data?.[0]?.unit, 'USD')
  assert.equal(en.data?.[0]?.planName, 'SiliconFlow (EN)')

  const missing = parseSiliconFlowBalance({}, true)
  assert.equal(missing.success, false)
  assert.equal(missing.error, "Missing 'data' field in response")
})

void test('OpenRouter subtracts usage from credits', () => {
  const result = parseOpenRouterCredits({ data: { total_credits: 20, total_usage: 7.5 } })
  assert.equal(result.data?.[0]?.remaining, 12.5)
  assert.equal(result.data?.[0]?.total, 20)
  assert.equal(result.data?.[0]?.used, 7.5)
  assert.equal(result.data?.[0]?.isValid, true)

  const spent = parseOpenRouterCredits({ data: { total_credits: 20, total_usage: 20 } })
  assert.equal(spent.data?.[0]?.isValid, false)
  assert.equal(spent.data?.[0]?.invalidMessage, 'No credits remaining')
})

void test('Novita converts 0.0001-USD units', () => {
  const result = parseNovitaBalance({ availableBalance: 123456 })
  assert.equal(result.data?.[0]?.remaining, 12.3456)
  assert.equal(result.data?.[0]?.unit, 'USD')

  const empty = parseNovitaBalance({ availableBalance: 0 })
  assert.equal(empty.data?.[0]?.isValid, false)
  assert.equal(empty.data?.[0]?.invalidMessage, 'No balance remaining')
})
