// Self-check for the cc-switch preset extractor's safe JS-literal parser and mapper.
// Run from apps/server:  pnpm selfcheck
//
// Never reads the real cc-switch executable: the snippets are hand-written to pin
// literal handling, the three settingsConfig shapes, dedupe and secret stripping.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractPresetsFromJs, mapCcSwitchPresets, parseJsLiteral } from './cc-switch.js'

const SECRET = 'sk-secret-do-not-leak'

void test('parser handles escapes, !0/!1, undefined, trailing commas and rejects calls', () => {
  const v = parseJsLiteral(
    '{name:"Escaped \\"Quote\\"", yes:!0, no:!1, none:null, zero:undefined, list:[1,"two",], nested:{x:1e3,},}',
  ) as { name: string; yes: boolean; no: boolean; none: null; zero: undefined; list: unknown[]; nested: { x: number } }
  assert.equal(v.name, 'Escaped "Quote"')
  assert.equal(v.yes, true)
  assert.equal(v.no, false)
  assert.equal(v.none, null)
  assert.equal(v.zero, undefined)
  assert.deepEqual(v.list, [1, 'two'])
  assert.equal(v.nested.x, 1000)
  assert.throws(() => parseJsLiteral('{a:helper(1)}'))
  assert.throws(() => parseJsLiteral('{a:1} trailing'))
})

void test('extracts and maps env, baseUrl and escaped-quote presets without secrets', () => {
  const source = `
    const noise = [{name:"not a preset"}]
    const presets=[
      {name:"DSH Style",websiteUrl:"https://dsh.example",category:"third_party",icon:"dsh",iconColor:"#123456",apiKeyField:"ANTHROPIC_API_KEY",apiFormat:"anthropic",isOfficial:!0,settingsConfig:{env:{ANTHROPIC_BASE_URL:"https://api.dsh.example",ANTHROPIC_API_KEY:"${SECRET}",ANTHROPIC_MODEL:"claude-sonnet-4[1M]",ANTHROPIC_DEFAULT_SONNET_MODEL:"claude-sonnet-4[1m]",ANTHROPIC_DEFAULT_HAIKU_MODEL:"claude-haiku-4",ANTHROPIC_DEFAULT_OPUS_MODEL:"claude-opus-4",ANTHROPIC_SMALL_FAST_MODEL:"claude-flash",},},},
      {name:"OpenAI Base",websiteUrl:"https://openai.example",apiFormat:"openai",settingsConfig:{baseUrl:"https://api.openai.example/v1",apiKey:"${SECRET}",api:"openai-completions",models:[{id:"gpt-5",name:"GPT-5",},{id:"gpt-5-mini",name:"GPT-5 mini"},],},},
      {name:"Escaped \\"Quote\\" Provider",settingsConfig:{base_url:"https://quoted.example/v1",api:"chat_completions",models:["quoted-model"]},},
      {name:"Same Name",settingsConfig:{baseURL:"https://same1.example",api:"openai",models:{m1:{}}}},
      {name:"Same-Name",settingsConfig:{baseURL:"https://same2.example",api:"openai",models:{m2:{}}}},
      {name:"DSH Style",settingsConfig:{env:{ANTHROPIC_BASE_URL:"https://duplicate.example"}}},
      {name:"Helper Call",settingsConfig:{baseURL:"https://helper.example",api:"openai",models:[y("m")]}},
      {name:"No Base",settingsConfig:{api:"openai",models:{m:{}}}},
    ]
  `
  const presets = mapCcSwitchPresets(extractPresetsFromJs(source))
  assert.deepEqual(
    presets.map(p => p.id),
    ['dsh-style', 'openai-base', 'escaped-quote-provider', 'same-name', 'same-name-2'],
  )

  const byId = Object.fromEntries(presets.map(p => [p.id, p]))
  const dsh = byId['dsh-style']
  assert.equal(dsh.api, 'anthropic')
  assert.equal(dsh.baseUrl, 'https://api.dsh.example')
  assert.deepEqual(dsh.models, ['claude-sonnet-4', 'claude-opus-4', 'claude-haiku-4', 'claude-flash'])
  assert.equal(dsh.apiKeyField, 'ANTHROPIC_API_KEY')
  assert.equal(dsh.icon, 'dsh')
  assert.equal(dsh.iconColor, '#123456')
  assert.equal(dsh.category, 'third_party')
  assert.equal(dsh.websiteUrl, 'https://dsh.example')

  const openai = byId['openai-base']
  assert.equal(openai.api, 'openai_chat')
  assert.equal(openai.baseUrl, 'https://api.openai.example/v1')
  assert.deepEqual(openai.models, ['gpt-5', 'gpt-5-mini'])
  assert.equal(openai.apiKeyField, 'ANTHROPIC_AUTH_TOKEN')

  const quoted = byId['escaped-quote-provider']
  assert.equal(quoted.name, 'Escaped "Quote" Provider')
  assert.equal(quoted.api, 'openai_chat')
  assert.deepEqual(quoted.models, ['quoted-model'])

  // Whitelisted fields only: no key value, no raw config, no secret-looking string.
  const dump = JSON.stringify(presets)
  assert.ok(!dump.includes(SECRET))
  assert.ok(!dump.includes('sk-'))
  assert.ok(!dump.includes('"apiKey"'))
  assert.ok(!dump.includes('settingsConfig'))
  assert.ok(!dump.includes('API_KEY":"'))
})

void test('merges model ids from same-name rows across app families', () => {
  const source = `
    const dshModels=()=>[y("openai/gpt-5",{id:"gpt-5"}),y("openai/gpt-5-mini",{id:"gpt-5-mini"})]
    const claudeFamily = [
      {name:"Union Provider",apiFormat:"anthropic",settingsConfig:{env:{ANTHROPIC_BASE_URL:"https://union.example/anthropic",ANTHROPIC_MODEL:"claude-a",ANTHROPIC_DEFAULT_HAIKU_MODEL:"claude-b",ANTHROPIC_API_KEY:"${SECRET}"}}},
    ]
    const dshFamily = [
      {name:"Union Provider",settingsConfig:{baseUrl:"https://union.example/v1",api:"openai-completions",models:dshModels()}},
    ]
  `
  const out = mapCcSwitchPresets(extractPresetsFromJs(source))
  assert.equal(out.length, 1)
  assert.equal(out[0].baseUrl, 'https://union.example/anthropic')
  assert.equal(out[0].api, 'anthropic')
  assert.deepEqual(out[0].models, ['claude-a', 'claude-b', 'gpt-5', 'gpt-5-mini'])
  assert.ok(!JSON.stringify(out).includes(SECRET))
})
