// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const api = vi.hoisted(() => ({ registryCatalog: vi.fn(), setRegistries: vi.fn() }))

vi.mock('@lucky/client-runtime/apis/registries.js', () => api)

const { SourcesModal } = await import('@lucky/ui-settings-tools/tools/sources-modal.js')

const BUILTIN = { id: 'skillsh', kind: 'skill', name: 'skills.sh', baseUrl: 'https://skills.sh', builtin: true, adapter: 'skillsh', enabled: true }
const MIRROR = { id: 'my-mirror', kind: 'skill', name: '旧名', baseUrl: 'https://old.example', builtin: false, adapter: 'skillsh', enabled: true }
const OTHER_KIND = { id: 'my-mcp', kind: 'mcp', name: 'My MCP', baseUrl: 'https://mcp.example', builtin: false, adapter: 'official', enabled: true }
const ADAPTER = { id: 'skillsh', kind: 'skill', label: 'skills.sh', sub: '', baseUrlRequired: true, searchable: true }

/** Press a kit Button until `settled` holds. The kit renders a plain fallback
 *  until dsh's Button chunk loads and then swaps the element, so a click issued
 *  on the node that was just replaced is lost; re-reading the button on every
 *  attempt makes the press land. */
async function press(name: string, settled: () => boolean): Promise<void> {
  await waitFor(() => {
    if (!settled()) fireEvent.click(screen.getByRole('button', { name }))
  })
}

function openWith(sources: unknown[]): void {
  api.registryCatalog.mockResolvedValue({ ok: true, data: { sources, adapters: [ADAPTER] } })
  api.setRegistries.mockResolvedValue(sources)
  render(<SourcesModal kind="skill" open onClose={() => {}} />)
}

describe('SourcesModal custom sources', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('edits a custom source in place under its locked id and leaves other kinds untouched', async () => {
    openWith([BUILTIN, MIRROR, OTHER_KIND])
    fireEvent.click(await screen.findByRole('button', { name: '编辑 旧名（右键删除）' }))
    await waitFor(() => { expect(screen.queryByText('编辑自定义来源')).not.toBeNull() })
    // Built-ins are not editable rows.
    expect(screen.queryByRole('button', { name: /skills\.sh/ })).toBeNull()
    const id = screen.getByDisplayValue('my-mirror') as HTMLInputElement
    expect(id.disabled).toBe(true)
    fireEvent.change(screen.getByDisplayValue('旧名'), { target: { value: '新名' } })
    fireEvent.change(screen.getByDisplayValue('https://old.example'), { target: { value: 'https://new.example' } })
    await press('保存', () => api.setRegistries.mock.calls.length > 0)
    expect(api.setRegistries.mock.calls[0]?.[0]).toEqual([
      OTHER_KIND,
      BUILTIN,
      expect.objectContaining({ id: 'my-mirror', kind: 'skill', name: '新名', baseUrl: 'https://new.example', adapter: 'skillsh', builtin: false, enabled: true }),
    ])
  })

  it('toggles a custom source off, writing the enabled flag for that row only', async () => {
    openWith([BUILTIN, MIRROR, OTHER_KIND])
    const toggle = await screen.findByRole('switch', { name: '旧名' })
    expect((toggle as HTMLInputElement).checked).toBe(true)
    fireEvent.click(toggle)
    await waitFor(() => { expect(api.setRegistries).toHaveBeenCalled() })
    expect(api.setRegistries.mock.calls[0]?.[0]).toEqual([
      OTHER_KIND,
      BUILTIN,
      expect.objectContaining({ id: 'my-mirror', kind: 'skill', enabled: false }),
    ])
  })

  it('swaps the switch for a delete button on right-click and restores it on another right-click', async () => {
    openWith([BUILTIN, MIRROR, OTHER_KIND])
    const row = await screen.findByRole('button', { name: '编辑 旧名（右键删除）' })
    expect(screen.getByRole('switch', { name: '旧名' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '删除 旧名' })).toBeNull()
    fireEvent.contextMenu(row)
    expect(screen.queryByRole('switch', { name: '旧名' })).toBeNull()
    expect(screen.getByRole('button', { name: '删除 旧名' })).toBeTruthy()
    fireEvent.contextMenu(row)
    expect(screen.getByRole('switch', { name: '旧名' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '删除 旧名' })).toBeNull()
    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByRole('button', { name: '删除 旧名' }))
    await waitFor(() => { expect(api.setRegistries).toHaveBeenCalled() })
    expect(api.setRegistries.mock.calls[0]?.[0]).toEqual([OTHER_KIND, BUILTIN])
  })

  it('names an adapter the catalog no longer lists instead of swapping in a default', async () => {
    openWith([BUILTIN, { ...MIRROR, adapter: 'ghost-adapter' }])
    fireEvent.click(await screen.findByRole('button', { name: '编辑 旧名（右键删除）' }))
    await waitFor(() => { expect(screen.queryByText('编辑自定义来源')).not.toBeNull() })
    expect(await screen.findByDisplayValue('ghost-adapter')).toBeTruthy()
    fireEvent.change(screen.getByDisplayValue('旧名'), { target: { value: '新名' } })
    // The registered-adapter check refuses the save and names the missing adapter.
    const refused = (): boolean => screen.queryByText('适配器 “ghost-adapter” 尚未注册 — 先安装提供它的插件') !== null
    await press('保存', refused)
    expect(refused()).toBe(true)
    expect(api.setRegistries).not.toHaveBeenCalled()
  })
})
