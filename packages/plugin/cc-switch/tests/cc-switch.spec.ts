// Self-check for the cc-switch preset extractor's safe JS-literal parser and mapper.
//
//
// Never reads the real cc-switch executable: the snippets are hand-written to pin
// literal handling, the three settingsConfig shapes, dedupe and secret stripping.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { extractFormConfigFromJs, extractIconMetadataFromJs, extractPresetsFromJs, extractUsageConfigFromJs, mapCcSwitchPresets } from '@lucky/cc-switch/cc-switch.js'

const SECRET = 'sk-secret-do-not-leak'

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

void test('a declared wire format is kept verbatim and beats the env-based family default', () => {
  const source = `
    const presets=[
      {name:"Responses Declared",apiFormat:"openai_responses",settingsConfig:{env:{ANTHROPIC_BASE_URL:"https://resp.example",ANTHROPIC_AUTH_TOKEN:"${SECRET}"}}},
      {name:"Gemini Declared",apiFormat:"gemini_native",settingsConfig:{baseUrl:"https://gemini.example",apiKey:"${SECRET}"}},
      {name:"Chat Declared",apiFormat:"openai_chat",settingsConfig:{env:{ANTHROPIC_BASE_URL:"https://chat.example"}}},
      {name:"Pi Responses",settingsConfig:{baseUrl:"https://pi.example/v1",api:"openai-responses"}},
      {name:"Pi Gemini",settingsConfig:{baseUrl:"https://pigraphy.example",api:"google-generative-ai"}},
      {name:"Claude Family Default",settingsConfig:{env:{ANTHROPIC_BASE_URL:"https://fam.example",ANTHROPIC_AUTH_TOKEN:"${SECRET}"}}},
    ]
  `
  const byId = Object.fromEntries(mapCcSwitchPresets(extractPresetsFromJs(source)).map(p => [p.id, p.api]))
  assert.deepEqual(byId, {
    'responses-declared': 'openai_responses',
    'gemini-declared': 'gemini_native',
    'chat-declared': 'openai_chat',
    'pi-responses': 'openai_responses',
    'pi-gemini': 'gemini_native',
    'claude-family-default': 'anthropic',
  })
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

void test('extracts local icon metadata into picker rows without bundled assets', () => {
  const source = `
    const icons={alpha:{name:"alpha",displayName:"Alpha",category:"ai-provider",shape:"tile",keywords:["alpha","a"],defaultColor:"#123456"},beta:{name:"beta",displayName:"Beta",defaultColor:"currentColor"}};
    const noise={not:true};`
  const map = extractIconMetadataFromJs([source])
  assert.deepEqual(map.get('alpha'), {
    id: 'alpha',
    name: 'Alpha',
    keywords: ['alpha', 'a'],
    defaultColor: '#123456',
    category: 'ai-provider',
  })
  assert.deepEqual(map.get('beta'), {
    id: 'beta',
    name: 'Beta',
    defaultColor: 'currentColor',
  })
})

void test('extracts usage templates, detector tables, defaults and display strings', () => {
  const chunks = [
    {
      key: '/assets/main-test.js',
      text: `
        function Wt(e,t=""){return new RegExp("^"+e+(t||""),"i")}
        const codingPlans=[
          {id:"kimi",label:"Kimi For Coding",pattern:Wt(String.raw\`api[.]kimi[.]com\`,"/coding")},
          {id:"zhipu_team",label:"Zhipu GLM Team",pattern:null},
        ];
        const balances=[
          {id:"deepseek",label:"DeepSeek",pattern:Wt(String.raw\`deepseek[.]com\`)},
          {id:"88api",label:"88API",pattern:/88api[.]ai/i,enabledByDefault:!0},
        ];
        function detectPlan(u){for(const p of codingPlans)if(p.pattern?.test(u))return p.id;return null}
        function detectBalance(u){return balances.find(p=>p.pattern.test(u))}
        function seedPlan(u){const hit=detectPlan(u);return {usage_script:{templateType:ie.TOKEN_PLAN,codingPlanProvider:hit}}}
        function seedBalance(u){const hit=detectBalance(u);return {templateType:ie.BALANCE,enabledByDefault:hit?.enabledByDefault}}
        const gR={enabled:!1,language:"javascript",code:"",timeout:10,autoQueryInterval:5};
        const au={five_hour:"subscription.fiveHour",weekly_limit:"subscription.sevenDay",monthly:"subscription.monthly"};
      `,
    },
    {
      key: '/assets/useMoneyFormat-test.js',
      text: 'const ie={CUSTOM:"custom",GENERAL:"general",NEW_API:"newapi",SUB2API:"sub2api",GITHUB_COPILOT:"github_copilot",TOKEN_PLAN:"token_plan",BALANCE:"balance",OFFICIAL_SUBSCRIPTION:"official_subscription"};',
    },
    {
      key: '/assets/UsageScriptModal-test.js',
      text: `
        const codes={
          [ie.CUSTOM]:\`({planName:"\${e("usageScript.defaultPlan")}"})\`,
          [ie.GENERAL]:\`({url:"{{baseUrl}}"})\`,
          [ie.NEW_API]:"",
          [ie.SUB2API]:"",
          [ie.GITHUB_COPILOT]:"",
          [ie.TOKEN_PLAN]:"",
          [ie.BALANCE]:"",
          [ie.OFFICIAL_SUBSCRIPTION]:"",
        };
        const labels={
          [ie.CUSTOM]:"usageScript.templateCustom",
          [ie.GENERAL]:"usageScript.templateGeneral",
          [ie.NEW_API]:"usageScript.templateNewAPI",
          [ie.SUB2API]:"usageScript.templateSub2API",
          [ie.GITHUB_COPILOT]:"usageScript.templateCopilot",
          [ie.TOKEN_PLAN]:"usageScript.templateTokenPlan",
          [ie.BALANCE]:"usageScript.templateBalance",
          [ie.OFFICIAL_SUBSCRIPTION]:"usageScript.templateOfficialSubscription",
        };
        const native=new Set([ie.GITHUB_COPILOT,ie.TOKEN_PLAN,ie.BALANCE,ie.OFFICIAL_SUBSCRIPTION]);
      `,
    },
    {
      key: '/assets/zh-test.js',
      text: `
        const usageScript={templateCustom:"自定义",templateGeneral:"通用",templateNewAPI:"NewAPI",templateSub2API:"Sub2API",templateCopilot:"GitHub Copilot",templateTokenPlan:"Token Plan",templateBalance:"官方",templateOfficialSubscription:"官方订阅",defaultPlan:"默认套餐",queryFailedMessage:"查询失败",tokenPlanHint:"自动查询"};
        const zhSub={fiveHour:"5 小时",sevenDay:"每周",monthly:"每月",resetsIn:"{{time}}后重置",short:{fiveHour:"5 小时",sevenDay:"每周",monthly:"每月"}};
        const zhQuota={tierLeft:"{{labelSp}}剩余 {{value}}%",failed:"额度查询失败",updatedAt:"{{time}}更新"};
        const zhUsage=JSON.parse('{"planUsage":"套餐用量","queryFailed":"查询失败","justNow":"刚刚"}');
      `,
    },
  ]
  const config = extractUsageConfigFromJs(chunks)
  assert.deepEqual(config.templates.map(t => [t.type, t.key, t.label, t.native, t.freeform]), [
    ['custom', 'CUSTOM', '自定义', false, true],
    ['general', 'GENERAL', '通用', false, false],
    ['newapi', 'NEW_API', 'NewAPI', false, false],
    ['sub2api', 'SUB2API', 'Sub2API', false, false],
    ['github_copilot', 'GITHUB_COPILOT', 'GitHub Copilot', true, false],
    ['token_plan', 'TOKEN_PLAN', 'Token Plan', true, false],
    ['balance', 'BALANCE', '官方', true, false],
    ['official_subscription', 'OFFICIAL_SUBSCRIPTION', '官方订阅', true, false],
  ])
  assert.equal(config.templates[0]?.code, '({planName:"默认套餐"})')
  assert.equal(config.templates[1]?.code, '({url:"{{baseUrl}}"})')
  assert.deepEqual(config.defaults, {
    enabled: false,
    language: 'javascript',
    code: '',
    timeout: 10,
    autoQueryInterval: 5,
  })
  assert.deepEqual(config.codingPlans.map(d => d.id), ['kimi', 'zhipu_team'])
  assert.deepEqual(config.codingPlans[0]?.pattern, { source: '^api[.]kimi[.]com\\/coding', flags: 'i' })
  assert.equal(config.codingPlans[1]?.pattern, null)
  assert.deepEqual(config.balances.map(d => [d.id, d.enabledByDefault]), [['deepseek', undefined], ['88api', true]])
  assert.deepEqual(config.balances[0]?.pattern, { source: '^deepseek[.]com', flags: 'i' })
  assert.deepEqual(config.balances[1]?.pattern, { source: '88api[.]ai', flags: 'i' })
  assert.equal(config.strings['usageScript.templateCustom'], '自定义')
  assert.equal(config.strings['subscription.fiveHour'], '5 小时')
  assert.equal(config.strings['subscription.short.monthly'], '每月')
  assert.equal(config.strings['quota.tierLeft'], '{{labelSp}}剩余 {{value}}%')
  assert.equal(config.strings['usage.planUsage'], '套餐用量')
  assert.equal(config.codingPlanTemplate, 'token_plan')
  assert.equal(config.balanceTemplate, 'balance')
  assert.deepEqual(config.tierLabels, { five_hour: '5 小时', weekly_limit: '每周', monthly: '每月' })
})

void test('extracts the add-provider form labels from the zh bundle and preset categories', () => {
  const locale = JSON.stringify({
    apiFormatAnthropic: 'Anthropic Messages (原生)',
    apiFormatOpenAIChat: 'OpenAI Chat Completions (需开启路由)',
    apiFormatOpenAIResponses: 'OpenAI Responses API (需开启路由)',
    apiFormatGeminiNative: 'Gemini Native generateContent (需开启路由)',
    categoryOfficial: '官方',
    categoryCnOfficial: '开源官方',
    categoryAggregation: '聚合服务',
    categoryThirdParty: '第三方',
    authFieldAuthToken: 'ANTHROPIC_AUTH_TOKEN（默认）',
    authFieldApiKey: 'ANTHROPIC_API_KEY',
  })
  const presets = mapCcSwitchPresets(extractPresetsFromJs(`
    const presets=[
      {name:"LM Studio",category:"local",icon:"lmstudio",settingsConfig:{baseUrl:"http://localhost:1234/v1"}},
      {name:"Kimi",category:"cn_official",icon:"kimi",settingsConfig:{baseUrl:"https://api.kimi.example/v1"}},
    ]
  `))
  const form = extractFormConfigFromJs(
    [{ key: '/assets/zh-x.js', text: `const usageScript={};const zh=${JSON.stringify(locale)};` }],
    presets,
  )
  assert.deepEqual(form.apiFormats.map(option => option.value), ['anthropic', 'openai_chat', 'openai_responses', 'gemini_native'])
  assert.equal(form.apiFormats[0]?.label, 'Anthropic Messages (原生)')
  assert.deepEqual(form.authFields, [
    { value: 'ANTHROPIC_AUTH_TOKEN', label: 'ANTHROPIC_AUTH_TOKEN（默认）' },
    { value: 'ANTHROPIC_API_KEY', label: 'ANTHROPIC_API_KEY' },
  ])
  assert.deepEqual(form.categories.map(option => option.value), ['official', 'cn_official', 'aggregator', 'third_party', 'local'])
  assert.equal(form.categories.find(option => option.value === 'cn_official')?.label, '开源官方')
  assert.equal(form.categories.find(option => option.value === 'local')?.label, 'local')
})
