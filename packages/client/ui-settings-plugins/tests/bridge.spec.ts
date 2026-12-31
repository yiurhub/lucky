// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'

vi.mock('@lucky/client-runtime/remote/index.js', () => ({ invoke: vi.fn() }))

import { invoke } from '@lucky/client-runtime/remote/index.js'
import {
  builtinLedger,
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

void test('builtin ledger lists each built-in as a sidebar item', () => {
  const ledger = builtinLedger([{ id: '@lucky/cc-switch' }, { id: '@lucky/ui-window-pet' }])
  assert.deepEqual(ledger.items, [
    { id: '@lucky/cc-switch', label: '@lucky/cc-switch' },
    { id: '@lucky/ui-window-pet', label: '@lucky/ui-window-pet' },
  ])
  assert.equal(ledger.itemControls.size, 0)
  assert.equal(ledger.bundles.size, 0)
  assert.equal(ledger.rows.size, 0)
  assert.deepEqual(ledger.sections, [])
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
    const state = bridge.controller.getSnapshot()
    assert.equal(state.status, 'ready')
    assert.deepEqual(state.packages.map(pkg => pkg.name), ['@lucky/demo'])
    assert.deepEqual(mocked.mock.calls.map(call => call[0]), [
      'pluginManager.listBundles',
      'pluginManager.listPlugins',
    ])

    bridge.setBuiltins([{ id: '@lucky/cc-switch', version: '1.0.0', description: 'switch' }])
    assert.deepEqual(bridge.ledger.getSnapshot().items, [{ id: '@lucky/cc-switch', label: '@lucky/cc-switch' }])
    assert.equal(bridge.builtin('@lucky/cc-switch')?.version, '1.0.0')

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
