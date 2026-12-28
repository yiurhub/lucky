// Shipped skill instructions are model-facing prompt text. They must describe
// the current architecture — provider-layer method RPC, dsh's profile store,
// dsh-owned MCP/skills — and carry no retired paths or services.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'

const skillsDir = fileURLToPath(new URL('../../../../.agents/skills/', import.meta.url))
const skills = readdirSync(skillsDir).map(name => ({
  name,
  text: readFileSync(join(skillsDir, name, 'SKILL.md'), 'utf8'),
}))

const RETIRED = [
  /~\/\.lucky\/mcp\.json/iu,
  /profiles\/default/iu,
  /session\.json/iu,
  /models\.dev/iu,
  /apps\/server/iu,
  /\/api\/v1/iu,
  /\/api\/events/iu,
  /\bHono\b/u,
]

void test('shipped skills carry no retired architecture references', () => {
  assert.ok(skills.length > 0)
  for (const { name, text } of skills) {
    for (const pattern of RETIRED) {
      assert.doesNotMatch(text, pattern, `${name} still matches ${String(pattern)}`)
    }
  }
})

void test('shipped skills speak the provider-layer method RPC surface', () => {
  for (const { name, text } of skills) {
    assert.match(text, /http:\/\/127\.0\.0\.1:14521\/api\//u, `${name} should call the provider-layer RPC endpoint`)
  }
})

void test('the providers skill matches dsh-owned persistence and protocols', () => {
  const text = skills.find(skill => skill.name === 'lucky-providers')?.text ?? ''
  assert.doesNotMatch(text, /stay in memory|gone after it/u)
  assert.match(text, /gemini_native/u)
  assert.match(text, /extras/u)
})
