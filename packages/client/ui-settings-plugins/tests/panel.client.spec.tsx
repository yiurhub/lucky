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

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const mockPluginBackend = (): void => {
  vi.mocked(invoke).mockImplementation(async (endpoint: string) => {
    if (endpoint === 'pluginManager.listBundles') {
      return [{
        name: '@lucky/demo-plugin', official: false, availability: 'profile', version: '1.2.3',
        description: 'A lucky demo plugin',
        meta: { title: '@lucky/demo-plugin', description: 'A lucky demo plugin' },
        source: '^1.2.3',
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
}

void test('lists only lucky plugins and renders dsh native detail for installed and built-in entries', async () => {
  mockPluginBackend()
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({
      en: '# @lucky/demo-builtin\n\nReal English README body.',
      zh: '# @lucky/demo-builtin\n\n真实中文文档正文。',
    }),
  })))
  render(<PluginsPanel />)

  expect(await screen.findByText('@lucky/demo-plugin')).toBeTruthy()
  expect(await screen.findByText('@lucky/demo-builtin')).toBeTruthy()
  expect(screen.getByText('已安装')).toBeTruthy()
  // Built-ins live in the contributed section, rendered under our heading.
  expect(screen.getByText('内置插件')).toBeTruthy()

  fireEvent.click(screen.getByText('@lucky/demo-plugin'))
  expect(await screen.findByText('A lucky demo plugin')).toBeTruthy()
  expect(screen.getByText('版本信息')).toBeTruthy()

  // Built-ins open dsh's native package detail: hero, description, version,
  // read-only status, component row, and the Overview document.
  fireEvent.click(screen.getByText('@lucky/demo-builtin'))
  expect((await screen.findAllByText('A built-in')).length).toBeGreaterThan(0)
  expect(screen.getByText('v0.1.0')).toBeTruthy()
  expect(screen.getByText('只读项，不能停用或卸载')).toBeTruthy()
  expect(screen.getByText('版本信息')).toBeTruthy()
  expect(screen.getByText('包含的组件')).toBeTruthy()
  expect(screen.getByText('共 1 个')).toBeTruthy()
  expect(screen.getByText('运行中')).toBeTruthy()
  expect(screen.getByText('代码来源')).toBeTruthy()
  expect(screen.queryByText('这个插件包不包含任何组件。')).toBeNull()
  expect(screen.queryByText('无法读取详细介绍')).toBeNull()

  fireEvent.click(screen.getByText('概述'))
  expect(await screen.findByText('真实中文文档正文。')).toBeTruthy()
  expect(screen.queryByText('这是随 Lucky 一起发布的内置插件，只读，无需安装或配置。')).toBeNull()
  expect(screen.queryByText('无法读取详细介绍')).toBeNull()
})

void test('install dialog offers lucky presets only, never dsh official plugin presets', async () => {
  mockPluginBackend()
  render(<PluginsPanel />)
  expect(await screen.findByText('@lucky/demo-plugin')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '添加插件' }))
  const field = (await screen.findByPlaceholderText('例如 lucky-plugin-example')) as HTMLInputElement
  expect(field).toBeTruthy()
  fireEvent.click(screen.getByText('插件安装引导和示例'))
  expect((await screen.findAllByText('lucky-plugin-example')).length).toBeGreaterThan(0)
  expect(document.body.textContent ?? '').not.toContain('dsh-plugin-whale-pet')
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))

  fireEvent.click(screen.getByRole('button', { name: '选择添加插件方式' }))
  expect(await screen.findByText('安装 lucky 插件')).toBeTruthy()
  expect(screen.getByText('搜索插件')).toBeTruthy()
})
