// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Skill } from '@lucky/client-runtime/apis/skills.js'

const api = vi.hoisted(() => ({
  listSkills: vi.fn<() => Promise<Skill[]>>(),
  toggleSkill: vi.fn<(name: string, enabled: boolean) => Promise<{ ok: boolean; error?: string; status?: number }>>(),
  uninstallSkill: vi.fn<(name: string) => Promise<{ ok: boolean; error?: string; status?: number }>>(),
  checkSkillUpdates: vi.fn<(names: string[], force?: boolean) => Promise<Record<string, { name: string; updateAvailable: boolean }>>>(),
  updateSkill: vi.fn<(name: string) => Promise<{ ok: boolean; error?: string; status?: number }>>(),
  readSkill: vi.fn<() => Promise<null>>(),
  searchSkills: vi.fn<() => Promise<null>>(),
  installSkill: vi.fn<() => Promise<{ ok: boolean }>>(),
  skillSources: vi.fn<() => Promise<never[]>>(),
  previewSkill: vi.fn<() => Promise<{ ok: boolean }>>(),
}))

const events = vi.hoisted(() => ({
  handler: null as ((event: string, payload: unknown) => void) | null,
}))

const ui = vi.hoisted(() => ({
  toast: vi.fn<(text: string, durationMs?: number, onRetry?: () => void, kind?: string) => void>(),
}))

vi.mock('@lucky/client-runtime/apis/skills.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/client-runtime/apis/skills.js')>()
  return { ...actual, ...api }
})
vi.mock('@lucky/client-runtime/core/api-client.js', () => ({
  connectEvents: (onEvent: (event: string, payload: unknown) => void) => {
    events.handler = onEvent
    return () => {}
  },
}))
vi.mock('@lucky/client-runtime/stores/ui-store.js', () => ({
  useUIActions: () => ({ toast: ui.toast }),
}))

const { SkillsTab } = await import('@lucky/ui-settings-tools/tools/skills-tab.js')

beforeEach(() => {
  api.checkSkillUpdates.mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  events.handler = null
  vi.clearAllMocks()
})

function skill(overrides: Partial<Skill> & Pick<Skill, 'name'>): Skill {
  return {
    description: '',
    source: 'acme/skills',
    installedAt: 1_700_000_000_000,
    enabled: true,
    ...overrides,
  }
}

describe('SkillsTab', () => {
  it('renders the loading skeleton rows and lets a bone skip loading', async () => {
    api.listSkills.mockReturnValue(new Promise<Skill[]>(() => {}))
    api.toggleSkill.mockResolvedValue({ ok: true })
    const view = render(<SkillsTab />)
    expect(screen.getByText('加载中')).toBeTruthy()
    const meta = view.container.querySelector('.skills-zone-meta')
    const indicator = meta?.querySelector('.ui-loading-inline [data-loading-indicator]') as HTMLElement | null
    expect(indicator).toBeTruthy()
    expect(indicator?.style.getPropertyValue('--ui-loading-size')).toBe('')
    const bones = view.container.querySelectorAll('.hit-card.is-skeleton')
    expect(bones).toHaveLength(2)
    expect(bones[0]?.getAttribute('role')).toBe('button')
    expect(bones[0]?.getAttribute('title')).toBe('点击跳过加载')
    fireEvent.click(bones[0]!)
    expect(await screen.findByText('还没有安装任何 skill')).toBeTruthy()
  })

  it('renders loaded rows and toggles a card with the flipped value optimistically', async () => {
    api.listSkills.mockResolvedValue([
      skill({ name: 'alpha', description: 'Alpha skill', enabled: true }),
      skill({ name: 'beta', description: 'Beta skill', enabled: false }),
    ])
    let resolveToggle: (result: { ok: boolean }) => void = () => {}
    api.toggleSkill.mockReturnValue(new Promise((resolve) => { resolveToggle = resolve }))
    render(<SkillsTab />)
    const alpha = await screen.findByRole('button', { name: '关闭 alpha（右键查看详情）' })
    const beta = screen.getByRole('button', { name: '开启 beta（右键查看详情）' })
    expect(beta.className).toContain('is-off')
    expect(screen.getByText('2/2 个')).toBeTruthy()
    expect(screen.getByText('启用')).toBeTruthy()
    expect(screen.getByText('已关闭')).toBeTruthy()

    fireEvent.click(alpha)
    expect(api.toggleSkill).toHaveBeenCalledExactlyOnceWith('alpha', false)
    const flipped = screen.getByRole('button', { name: '开启 alpha（右键查看详情）' })
    expect(flipped.className).toContain('is-off')
    expect(flipped.className).toContain('is-toggling')

    await act(async () => {
      resolveToggle({ ok: true })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(flipped.className).not.toContain('is-toggling')
    })
  })

  it('patches enabled state from the skill.enabled-changed event and ignores malformed frames', async () => {
    api.listSkills.mockResolvedValue([skill({ name: 'alpha', enabled: true })])
    render(<SkillsTab />)
    await screen.findByRole('button', { name: '关闭 alpha（右键查看详情）' })
    expect(events.handler).toBeTypeOf('function')

    act(() => {
      events.handler?.('skill.enabled-changed', { name: 'alpha', enabled: false })
    })
    expect(screen.getByRole('button', { name: '开启 alpha（右键查看详情）' })).toBeTruthy()
    expect(screen.getByText('已关闭')).toBeTruthy()

    act(() => {
      events.handler?.('skill.enabled-changed', { name: 'alpha', enabled: 'nope' })
      events.handler?.('other.event', { name: 'alpha', enabled: true })
    })
    expect(screen.getByRole('button', { name: '开启 alpha（右键查看详情）' })).toBeTruthy()
  })

  it('renders the empty state when no skill is installed', async () => {
    api.listSkills.mockResolvedValue([])
    render(<SkillsTab />)
    expect(await screen.findByText('还没有安装任何 skill')).toBeTruthy()
    expect(screen.getByText('0/0 个')).toBeTruthy()
  })

  it('checks updates asynchronously and shows an update button only for updated skills', async () => {
    api.listSkills.mockResolvedValue([
      skill({ name: 'alpha', upstream: { id: 'anthropics/skills/alpha', registryId: 'skills.sh' } }),
      skill({ name: 'beta', upstream: { id: 'anthropics/skills/beta', registryId: 'skills.sh' } }),
    ])
    let resolveCheck: (r: Record<string, { name: string; updateAvailable: boolean }>) => void = () => {}
    api.checkSkillUpdates
      .mockReturnValueOnce(new Promise((resolve) => { resolveCheck = resolve }))
      .mockResolvedValue({
        alpha: { name: 'alpha', updateAvailable: false },
        beta: { name: 'beta', updateAvailable: false },
      })
    api.updateSkill.mockResolvedValue({ ok: true })

    render(<SkillsTab />)
    expect(await screen.findByRole('button', { name: '关闭 alpha（右键查看详情）' })).toBeTruthy()
    expect(api.checkSkillUpdates).toHaveBeenCalledWith(['alpha', 'beta'], false)
    expect(screen.queryByRole('button', { name: '更新 alpha' })).toBeNull()
    expect(screen.getByRole('button', { name: '全部更新' }).hasAttribute('disabled')).toBe(true)

    await act(async () => {
      resolveCheck({
        alpha: { name: 'alpha', updateAvailable: true },
        beta: { name: 'beta', updateAvailable: false },
      })
      await Promise.resolve()
    })
    const updateBtn = await screen.findByRole('button', { name: '更新 alpha' })
    expect(screen.queryByRole('button', { name: '更新 beta' })).toBeNull()
    expect(updateBtn.querySelector('svg')).toBeTruthy()
    expect(updateBtn.textContent).toBe('')
    expect(screen.getByRole('button', { name: '全部更新' }).hasAttribute('disabled')).toBe(false)

    fireEvent.click(updateBtn)
    await waitFor(() => {
      expect(api.updateSkill).toHaveBeenCalledExactlyOnceWith('alpha')
    })
    expect(ui.toast).toHaveBeenCalledWith('「alpha」更新成功', 2600, undefined, 'success')
    await waitFor(() => {
      expect(api.listSkills.mock.calls.length).toBeGreaterThan(1)
      expect(screen.queryByRole('button', { name: '更新 alpha' })).toBeNull()
    })
  })

  it('updates all outdated skills from the icon-only update-all button', async () => {
    api.listSkills.mockResolvedValue([
      skill({ name: 'alpha', source: 'anthropics/skills' }),
      skill({ name: 'beta', source: 'anthropics/skills' }),
      skill({ name: 'gamma', source: 'anthropics/skills' }),
    ])
    api.checkSkillUpdates.mockResolvedValue({
      alpha: { name: 'alpha', updateAvailable: true },
      beta: { name: 'beta', updateAvailable: true },
      gamma: { name: 'gamma', updateAvailable: false },
    })
    api.updateSkill.mockResolvedValue({ ok: true })
    render(<SkillsTab />)
    const allBtn = await screen.findByRole('button', { name: '全部更新' })
    await waitFor(() => { expect(allBtn.hasAttribute('disabled')).toBe(false) })
    expect(allBtn.querySelector('svg')).toBeTruthy()
    expect(allBtn.textContent).toBe('')
    fireEvent.click(allBtn)
    await waitFor(() => { expect(api.updateSkill).toHaveBeenCalledTimes(2) })
    expect(api.updateSkill.mock.calls.map(call => call[0])).toEqual(['alpha', 'beta'])
    expect(ui.toast).toHaveBeenCalledWith('已更新 2 个技能', 2600, undefined, 'success')
    await waitFor(() => { expect(api.listSkills.mock.calls.length).toBeGreaterThan(1) })
  })

  it('checks legacy installed skills from their owner/repo source and forces checks on refresh', async () => {
    api.listSkills.mockResolvedValue([skill({ name: 'pdf', source: 'anthropics/skills' })])
    api.checkSkillUpdates.mockResolvedValue({ pdf: { name: 'pdf', updateAvailable: true } })
    render(<SkillsTab />)
    const updateBtn = await screen.findByRole('button', { name: '更新 pdf' })
    expect(updateBtn.querySelector('svg')).toBeTruthy()
    expect(api.checkSkillUpdates).toHaveBeenNthCalledWith(1, ['pdf'], false)
    expect(screen.getByText('1 个可用更新').className).toContain('ui-badge-info')

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => {
      expect(api.checkSkillUpdates).toHaveBeenCalledWith(['pdf'], true)
    })
  })

  it('surfaces update-check failures subtly without showing update buttons', async () => {
    api.listSkills.mockResolvedValue([skill({ name: 'pdf', source: 'anthropics/skills' })])
    api.checkSkillUpdates.mockRejectedValue(new Error('network down'))
    render(<SkillsTab />)
    const status = await screen.findByText('更新检查失败')
    expect(status.parentElement?.getAttribute('title')).toContain('network down')
    expect(status.className).toContain('ui-badge-neutral')
    expect(screen.queryByRole('button', { name: '更新 pdf' })).toBeNull()
  })
})
