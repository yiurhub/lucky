// Self-check for the coding-plan quota port (cc-switch `coding_plan.rs`).
// Run from apps/server:  pnpm selfcheck
//
// The live queries need real third-party credentials; what is pinned here is
// everything that can be wrong without them — provider detection, the tier
// parsers against captured response shapes, and the Volcengine signing string.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UsageDetector } from '@lucky/providers/usage-types.js'
import {
  codingPlanUsageFor,
  detectCodingPlanProvider,
  getCodingPlanQuota,
  parseCodingPlanTiers,
  parseKimiTiers,
  parseMinimaxTiers,
  parseOpencodeGoTiers,
  parseZhipuTokenTiers,
  volcengineCanonicalQuery,
  volcengineRegion,
  volcengineSign,
} from './coding-plan.js'

/** Detector fixtures shaped like cc-switch's extracted table. */
const PLAN_DETECTORS: UsageDetector[] = [
  { id: 'kimi', label: 'Kimi For Coding', pattern: { source: 'api\\.kimi\\.(?:com|ai)/coding', flags: 'i' } },
  { id: 'zhipu', label: 'Zhipu GLM (智谱)', pattern: { source: 'bigmodel\\.cn|api\\.z\\.ai', flags: 'i' } },
  { id: 'zhipu_team', label: 'Zhipu GLM Team (智谱团队)', pattern: null },
  { id: 'minimax', label: 'MiniMax', pattern: { source: 'api\\.(?:minimaxi\\.com|minimax\\.(?:io|cn))', flags: 'i' } },
  { id: 'zenmux', label: 'ZenMux', pattern: { source: 'zenmux\\.ai', flags: 'i' } },
  { id: 'volcengine', label: '火山方舟 (Volcengine)', pattern: { source: 'volces\\.com/api/(?:plan|coding)', flags: 'i' } },
  { id: 'opencode_go', label: 'OpenCode Go', pattern: { source: 'opencode\\.ai/(?:zen|inference)/go', flags: 'i' } },
  { id: 'command_code', label: 'Command Code', pattern: { source: 'api\\.commandcode\\.ai/provider', flags: 'i' } },
]

void test('detection follows the base URL, in cc-switch order', () => {
  assert.equal(detectCodingPlanProvider('https://api.kimi.com/coding', PLAN_DETECTORS), 'kimi')
  assert.equal(detectCodingPlanProvider('https://open.bigmodel.cn/api/anthropic', PLAN_DETECTORS), 'zhipu')
  assert.equal(detectCodingPlanProvider('https://api.z.ai/api/anthropic', PLAN_DETECTORS), 'zhipu')
  assert.equal(detectCodingPlanProvider('https://api.minimaxi.com/anthropic', PLAN_DETECTORS), 'minimax')
  assert.equal(detectCodingPlanProvider('https://api.minimax.io/anthropic', PLAN_DETECTORS), 'minimax')
  assert.equal(detectCodingPlanProvider('https://api.minimax.cn/anthropic', PLAN_DETECTORS), 'minimax')
  assert.equal(detectCodingPlanProvider('https://zenmux.ai/api/v1', PLAN_DETECTORS), 'zenmux')
  assert.equal(detectCodingPlanProvider('https://ark.cn-beijing.volces.com/api/plan', PLAN_DETECTORS), 'volcengine')
  assert.equal(detectCodingPlanProvider('https://ark.cn-beijing.volces.com/api/coding/v3', PLAN_DETECTORS), 'volcengine')
  assert.equal(detectCodingPlanProvider('https://api.commandcode.ai/provider', PLAN_DETECTORS), 'command_code')
})

void test('pay-as-you-go and unknown hosts stay unmatched', () => {
  // OpenCode Zen has no usage API — only the Go subscription does.
  assert.equal(detectCodingPlanProvider('https://opencode.ai/zen/v1', PLAN_DETECTORS), null)
  // DouBaoSeed pay-as-you-go has no plan quota.
  assert.equal(detectCodingPlanProvider('https://ark.cn-beijing.volces.com/api/v3', PLAN_DETECTORS), null)
  assert.equal(detectCodingPlanProvider('https://api.deepseek.com/v1', PLAN_DETECTORS), null)
  assert.equal(detectCodingPlanProvider('', PLAN_DETECTORS), null)
})

void test('OpenCode Go matches both base variants', () => {
  assert.equal(detectCodingPlanProvider('https://opencode.ai/zen/go', PLAN_DETECTORS), 'opencode_go')
  assert.equal(detectCodingPlanProvider('https://opencode.ai/zen/go/v1', PLAN_DETECTORS), 'opencode_go')
})

void test('usage seeding claims implemented coding plans only', () => {
  assert.deepEqual(codingPlanUsageFor('https://api.kimi.com/coding', PLAN_DETECTORS, 'token_plan'), {
    usage_script: { enabled: true, templateType: 'token_plan', code: '', codingPlanProvider: 'kimi' },
  })
  assert.equal(codingPlanUsageFor('https://api.commandcode.ai/provider', PLAN_DETECTORS, 'token_plan'), undefined)
  assert.equal(codingPlanUsageFor('https://api.deepseek.com/v1', PLAN_DETECTORS, 'token_plan'), undefined)
  assert.equal(codingPlanUsageFor('https://api.kimi.com/coding', PLAN_DETECTORS, undefined), undefined)
})

void test('detected plans without a ported query fail deterministically', async () => {
  const quota = await getCodingPlanQuota(
    { baseUrl: 'https://api.commandcode.ai/provider', apiKey: 'sk-x' },
    PLAN_DETECTORS,
  )
  assert.equal(quota.success, false)
  assert.equal(quota.error, 'Unsupported coding plan provider: command_code')
})

void test('Zhipu Team requires explicit credentials', async () => {
  const quota = await getCodingPlanQuota(
    { baseUrl: 'https://open.bigmodel.cn/api/anthropic', apiKey: 'sk-x', codingPlanProvider: 'zhipu_team' },
    PLAN_DETECTORS,
  )
  assert.equal(quota.success, false)
  assert.equal(quota.credentialStatus, 'not_found')
  assert.equal(quota.error, 'Zhipu team plan needs the API key + organization ID + project ID')
})

void test('Kimi reads the 5-hour window from limits[] and the weekly one from usage', () => {
  const tiers = parseKimiTiers({
    limits: [{ detail: { limit: '100', remaining: '25', resetTime: 1_800_000_000 } }],
    usage: { limit: 200, remaining: 200, resetTime: '2026-01-01T00:00:00Z' },
  })
  assert.deepEqual(
    tiers.map(t => [t.name, t.utilization]),
    [
      ['five_hour', 75],
      ['weekly_limit', 0],
    ],
  )
  // A second-granularity reset is widened to ISO 8601.
  assert.equal(tiers[0].resetsAt, new Date(1_800_000_000_000).toISOString())
  assert.equal(tiers[1].resetsAt, '2026-01-01T00:00:00Z')
})

void test('Zhipu classifies windows by `unit`, not by reset order', () => {
  // unit 3 = 5-hour, unit 6 = weekly. The weekly window resets sooner here,
  // which a reset-sorted heuristic would invert.
  const tiers = parseZhipuTokenTiers({
    limits: [
      { type: 'TOKENS_LIMIT', unit: 6, number: 7, percentage: 12.5, nextResetTime: 1_800_000_000_000 },
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 40, nextResetTime: 1_900_000_000_000 },
    ],
  })
  assert.deepEqual(
    tiers.map(t => [t.name, t.utilization]),
    [
      ['five_hour', 40],
      ['weekly_limit', 12.5],
    ],
  )
})

void test('Zhipu falls back to slot order when `unit` is unknown', () => {
  const tiers = parseZhipuTokenTiers({
    limits: [
      { type: 'TOKENS_LIMIT', percentage: 10, nextResetTime: 1_900_000_000_000 },
      { type: 'TOKENS_LIMIT', percentage: 20 },
    ],
  })
  // The entry with no reset takes the 5-hour slot.
  assert.deepEqual(
    tiers.map(t => [t.name, t.utilization]),
    [
      ['five_hour', 20],
      ['weekly_limit', 10],
    ],
  )
})

void test('Zhipu ignores non-quota limit types', () => {
  assert.deepEqual(parseZhipuTokenTiers({ limits: [{ type: 'OTHER', percentage: 99 }] }), [])
})

void test('MiniMax inverts remaining to used and gates the weekly bucket on status', () => {
  const general = {
    model_name: 'general',
    current_interval_remaining_percent: 30,
    end_time: 1_800_000_000_000,
    current_weekly_status: 1,
    current_weekly_remaining_percent: 80,
    weekly_end_time: 1_900_000_000_000,
  }
  const video = { model_name: 'video', current_interval_remaining_percent: 0 }
  assert.deepEqual(
    parseMinimaxTiers({ model_remains: [video, general] }).map(t => [t.name, t.utilization]),
    [
      ['five_hour', 70],
      ['weekly_limit', 20],
    ],
  )
  // status 3 = the plan has no weekly limit, so that bucket is dropped.
  const noWeekly = { ...general, current_weekly_status: 3 }
  assert.deepEqual(
    parseMinimaxTiers({ model_remains: [noWeekly] }).map(t => t.name),
    ['five_hour'],
  )
})

void test('OpenCode Go parses all three windows and drops a spent placeholder reset', () => {
  const tiers = parseOpencodeGoTiers({
    usage: {
      rolling: { status: 'ok', percent: 25, resetsAt: '2026-01-01T00:00:00Z' },
      weekly: { status: 'ok', percent: 0, resetsAt: '2026-01-01T00:00:00Z' },
      monthly: { status: 'rate-limited', percent: 100 },
    },
  })
  assert.deepEqual(
    tiers.map(t => [t.name, t.utilization]),
    [
      ['five_hour', 25],
      ['weekly_limit', 0],
      ['monthly', 100],
    ],
  )
  // A 0% window's upstream reset is a now-plus-window placeholder.
  assert.equal(tiers[1].resetsAt, null)
  assert.equal(tiers[0].resetsAt, '2026-01-01T00:00:00Z')
})

void test('OpenCode Go returns nothing when the shape moves', () => {
  assert.deepEqual(parseOpencodeGoTiers({ usage: { rolling: { status: 'ok' } } }), [])
  assert.deepEqual(parseOpencodeGoTiers({}), [])
})

void test('Volcengine Coding Plan maps window labels and loose field names', () => {
  const tiers = parseCodingPlanTiers({
    QuotaUsage: [
      { Level: 'session', Percent: 33 },
      { Level: 'monthly', UsedPercent: 12, ResetTimestamp: 1_800_000_000 },
      { Level: 'unknown', Percent: 99 },
    ],
  })
  assert.deepEqual(
    tiers.map(t => [t.name, t.utilization]),
    [
      ['five_hour', 33],
      ['monthly', 12],
    ],
  )
  // Seconds-granularity reset widened to ISO.
  assert.equal(tiers[1].resetsAt, new Date(1_800_000_000_000).toISOString())
})

void test('Volcengine region comes off the data-plane host', () => {
  assert.equal(volcengineRegion('https://ark.cn-beijing.volces.com/api/plan'), 'cn-beijing')
  assert.equal(volcengineRegion('https://ark.cn-shanghai.volces.com/api/coding/v3'), 'cn-shanghai')
  assert.equal(volcengineRegion('https://example.com/api/coding'), 'cn-beijing')
})

void test('Volcengine canonical query is key-sorted and URL-encoded', () => {
  assert.equal(
    volcengineCanonicalQuery('GetAFPUsage', 'cn-beijing'),
    'Action=GetAFPUsage&Region=cn-beijing&Version=2024-01-01',
  )
})

void test('Volcengine signing string is stable', () => {
  const { authorization, xDate, xContentSha256 } = volcengineSign(
    'AKTEST',
    'SKTEST',
    'cn-beijing',
    volcengineCanonicalQuery('GetAFPUsage', 'cn-beijing'),
    Buffer.alloc(0),
    new Date('2026-01-02T03:04:05Z'),
  )
  assert.equal(xDate, '20260102T030405Z')
  // sha256 of the empty body.
  assert.equal(xContentSha256, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  // Fixed header order and the `request` scope terminator — the two places a
  // standard SigV4 port signs wrong.
  assert.match(
    authorization,
    new RegExp('^HMAC-SHA256 Credential=AKTEST\\/20260102\\/cn-beijing\\/ark\\/request, SignedHeaders=host;x-date;x-content-sha256;content-type, Signature=[0-9a-f]{64}$'),
  )
  // Cross-checked against an independent implementation of the documented
  // algorithm, so this pins the port rather than merely restating it.
  assert.equal(
    authorization,
    'HMAC-SHA256 Credential=AKTEST/20260102/cn-beijing/ark/request, SignedHeaders=host;x-date;x-content-sha256;content-type, Signature=d73bce191e6651f19c937cfda501ce7e0de4693c33d78dd34afa476e25d88384',
  )
})
