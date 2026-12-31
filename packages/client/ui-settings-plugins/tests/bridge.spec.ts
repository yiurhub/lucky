// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'

vi.mock('@lucky/client-runtime/remote/index.js', () => ({ invoke: vi.fn() }))

import { invoke } from '@lucky/client-runtime/remote/index.js'
import {
  builtinBundle,
  builtinDetailMarkdown,
  builtinSectionSnapshot,
  createPluginsBridge,
  dshLocaleId,
  dshTranslator,
  mergeBuiltins,
  resolveLocalizedText,
} from '@lucky/ui-settings-plugins/bridge.js'

void test('dsh translator reads dsh plugin-manager dictionaries and interpolates', () => {
  const zh = dshTranslator('zh')
  const en = dshTranslator('en')
  assert.equal(zh('title'), '插件')
  assert.equal(en('title'), 'Plugins')
  assert.equal(zh('partsCountTotal', { count: '3' }), '共 3 个')
  assert.equal(en('versionTag', { version: '1.2.3' }), 'v1.2.3')
  assert.equal(zh('missing-key'), 'missing-key')
})

void test('translator overrides dsh install presets and copy with lucky ones', () => {
  const zh = dshTranslator('zh')
  const en = dshTranslator('en')
  assert.equal(zh('installGuideIdExample'), 'lucky-plugin-example')
  assert.equal(en('installGuideIdExample'), 'lucky-plugin-example')
  assert.equal(zh('installExisting'), '安装 lucky 插件')
  assert.equal(en('installExisting'), 'Install a lucky plugin')
  for (const key of ['installSpecPlaceholder', 'installGuideIdExample', 'installGuideIdHint', 'installGuideSafety']) {
    assert.ok(!zh(key).includes('dsh-plugin-whale-pet'), `zh ${key} leaks dsh preset`)
    assert.ok(!en(key).includes('dsh-plugin-whale-pet'), `en ${key} leaks dsh preset`)
    assert.ok(!en(key).includes('DeepSeek Harness'), `en ${key} mentions dsh`)
  }
  assert.ok(zh('installProblemNotBundle', { reason: 'x' }).includes('lucky'))
  assert.ok(zh('reasonManagementRequired').includes('lucky'))
})

void test('localized text resolves through the active language', () => {
  assert.equal(resolveLocalizedText('zh-CN', 'plain'), 'plain')
  assert.equal(resolveLocalizedText('zh-CN', { zh: '中文', en: 'English' }), '中文')
  assert.equal(resolveLocalizedText('en-US', { zh: '中文', en: 'English' }), 'English')
  assert.equal(resolveLocalizedText('en', { en: 'English' }), 'English')
  assert.equal(dshLocaleId('zh'), 'zh-CN')
  assert.equal(dshLocaleId('en'), 'en')
})

void test('built-ins merge server and client rows without duplicates', () => {
  const merged = mergeBuiltins(
    [{ id: '@lucky/tts-default', version: '1.0.0', description: 'server' }],
    [
      { id: '@lucky/tts-default', version: '9.9.9', description: 'client dup' },
      { id: '@lucky/ui-settings-tools', version: '1.0.0', description: 'client' },
    ],
  )
  assert.deepEqual(merged.map(row => row.id), ['@lucky/tts-default', '@lucky/ui-settings-tools'])
  assert.equal(merged[0]?.description, 'server')
})

void test('built-ins become read-only dsh bundles with a component row and a workspace section', () => {
  const row = builtinBundle({ id: '@lucky/cc-switch', version: '1.0.0', description: 'switch' })
  assert.equal(row.name, '@lucky/cc-switch')
  assert.equal(row.official, false)
  assert.equal(row.availability, 'installation')
  assert.equal(row.installed, true)
  assert.equal(row.enabled, true)
  assert.equal(row.removable, false)
  assert.equal(row.readOnlyReason, 'unaddressable')
  assert.deepEqual(row.meta, { description: 'switch' })
  assert.deepEqual(row.rows, [{
    rowId: '@lucky/cc-switch',
    moduleName: '@lucky/cc-switch',
    entryId: 'lucky-client:@lucky/cc-switch',
    meta: { title: '@lucky/cc-switch', description: 'switch' },
  }])

  const section = builtinSectionSnapshot(
    [{ id: '@lucky/cc-switch' }, { id: '@lucky/ui-window-pet' }],
    '内置插件',
  )
  assert.equal(section.label, '内置插件')
  assert.deepEqual(section.entries, [
    { id: '@lucky/cc-switch', label: '@lucky/cc-switch', packageName: '@lucky/cc-switch' },
    { id: '@lucky/ui-window-pet', label: '@lucky/ui-window-pet', packageName: '@lucky/ui-window-pet' },
  ])
  assert.deepEqual(section.ownedPackages, ['@lucky/cc-switch', '@lucky/ui-window-pet'])
})

void test('built-in detail markdown is localized and never empty', () => {
  const zh = builtinDetailMarkdown({ id: '@lucky/demo-builtin', version: '0.1.0', description: 'A built-in' }, 'zh-CN')
  assert.equal(zh.status, 'found')
  assert.equal(zh.origin, 'readme')
  assert.ok(zh.markdown.includes('# @lucky/demo-builtin'))
  assert.ok(zh.markdown.includes('A built-in'))
  assert.ok(zh.markdown.includes('版本：`0.1.0`'))
  assert.ok(zh.markdown.includes('lucky 内置插件'))
  const en = builtinDetailMarkdown({ id: '@lucky/demo-builtin' }, 'en')
  assert.ok(en.markdown.includes('Version') === false)
  assert.ok(en.markdown.includes('built-in lucky plugin'))
})

void test('bridge drives dsh plugin-manager controller through lucky pluginManager RPC', async () => {
  const mocked = vi.mocked(invoke)
  mocked.mockReset()
  mocked.mockImplementation(async (endpoint: string) => {
    if (endpoint === 'pluginManager.listBundles') {
      return [{
        name: '@lucky/demo', official: false, availability: 'profile', version: '1.0.0',
        description: 'Demo', enabled: true, installed: true, removable: true, optional: false,
        rows: [], overrides: [],
      }]
    }
    if (endpoint === 'pluginManager.listPlugins') return []
    throw new Error(`unexpected endpoint: ${endpoint}`)
  })

  const bridge = createPluginsBridge()
  try {
    await bridge.controller.load()
    let state = bridge.controller.getSnapshot()
    assert.equal(state.status, 'ready')
    assert.deepEqual(state.packages.map(pkg => pkg.name), ['@lucky/demo'])
    assert.deepEqual(mocked.mock.calls.map(call => call[0]), [
      'pluginManager.listBundles',
      'pluginManager.listPlugins',
    ])

    bridge.setBuiltins([{ id: '@lucky/cc-switch', version: '1.0.0', description: 'switch' }])
    await bridge.controller.load()
    state = bridge.controller.getSnapshot()
    const builtin = state.packages.find(pkg => pkg.name === '@lucky/cc-switch')
    assert.ok(builtin !== undefined, 'built-in bundle appended to the dsh listing')
    assert.equal(builtin.readOnlyReason, 'unaddressable')
    assert.equal(builtin.official, false)
    assert.equal(builtin.availability, 'installation')

    const props = bridge.pageProps(() => 't', () => null)
    for (const key of [
      'usePluginManager', 'useConfigLedger', 'usePluginTabs', 'useSections', 'useBundleDetails',
      'useLocale', 'useConfigurations', 'useTheme', 'useClientSync', 'useStore',
      'useDocumentPortal', 'useMediaQuery', 'actions', 'renderSlot', 'renderFactorySlot',
      'ensure', 'refresh', 'installFrom', 'setEnabled', 'uninstall', 'update',
      'confirm', 'cancelConfirm', 'openInstall', 'closeInstall', 'runInstall', 'cancelInstall',
    ]) {
      assert.ok(key in props, `missing page prop ${key}`)
    }
  } finally {
    bridge.dispose()
  }
})
