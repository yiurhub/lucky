// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

vi.mock('@lucky/client-runtime/remote/index.js', () => {
  const invoke = vi.fn()
  return {
    invoke,
    invokeOrNull: async (endpoint: string, input?: Record<string, unknown>) => {
      try {
        return await invoke(endpoint, input)
      } catch {
        return null
      }
    },
  }
})
vi.mock('@lucky/client-runtime/apis/events.js', () => ({ connectEvents: () => () => {} }))

import { invoke } from '@lucky/client-runtime/remote/index.js'
import { PluginsPanel } from '@lucky/ui-settings-plugins/plugins-panel.js'

afterEach(cleanup)

void test('renders dsh plugin manager page with lucky bundles and built-ins', async () => {
  vi.mocked(invoke).mockImplementation(async (endpoint: string) => {
    if (endpoint === 'pluginManager.listBundles') {
      return [{
        name: '@lucky/demo-plugin', official: false, availability: 'profile', version: '1.2.3',
        description: 'A lucky demo plugin',
        meta: { title: '@lucky/demo-plugin', description: 'A lucky demo plugin' },
        enabled: true, installed: true, removable: true, optional: false,
        rows: [], overrides: [],
      }]
    }
    if (endpoint === 'pluginManager.listPlugins') return []
    if (endpoint === 'pluginManager.readBundleDetail') return { status: 'none' }
    if (endpoint === 'pluginManager.listVersions') {
      return { status: 'refused', problem: 'not-updatable', reason: 'not a registry package', attempts: [] }
    }
    if (endpoint === 'pluginManager.registries') {
      return { registry: null, fallbackRegistries: [], resolved: null }
    }
    if (endpoint === 'plugins.list') {
      return { builtins: [{ id: '@lucky/demo-builtin', version: '0.1.0', description: 'A built-in' }] }
    }
    throw new Error(`unexpected endpoint: ${endpoint}`)
  })

  render(<PluginsPanel />)

  expect(await screen.findByText('@lucky/demo-plugin')).toBeTruthy()
  expect(await screen.findByText('@lucky/demo-builtin')).toBeTruthy()
  expect(screen.getByText('已安装')).toBeTruthy()
  expect(screen.getByText('内置')).toBeTruthy()

  fireEvent.click(screen.getByText('@lucky/demo-plugin'))
  expect(await screen.findByText('A lucky demo plugin')).toBeTruthy()

  fireEvent.click(screen.getByText('@lucky/demo-builtin'))
  expect((await screen.findAllByText('A built-in')).length).toBeGreaterThan(0)
})
