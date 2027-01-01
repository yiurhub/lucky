// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { RegistryHit, RegistrySource, SearchSourceError } from '@lucky/contracts/types.js'
import type { CatalogHit } from '@lucky/ui-settings/tools/shared.js'

const api = vi.hoisted(() => ({
  addMcpServer: vi.fn(),
  previewMcp: vi.fn(),
  searchMcp: vi.fn(),
  mcpSources: vi.fn(),
  installSkill: vi.fn(),
  previewSkill: vi.fn(),
  searchSkills: vi.fn(),
  skillSources: vi.fn(),
  checkSkillUpdates: vi.fn(),
  updateSkill: vi.fn(),
  providerCatalog: vi.fn(),
  providerSources: vi.fn(),
  providerCatalogDetail: vi.fn(),
}))

const ui = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('@lucky/client-runtime/apis/mcp.js', () => ({
  addMcpServer: api.addMcpServer,
  previewMcp: api.previewMcp,
  searchMcp: api.searchMcp,
  mcpSources: api.mcpSources,
}))
vi.mock('@lucky/client-runtime/apis/skills.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/client-runtime/apis/skills.js')>()
  return {
    ...actual,
    installSkill: api.installSkill,
    previewSkill: api.previewSkill,
    searchSkills: api.searchSkills,
    skillSources: api.skillSources,
    checkSkillUpdates: api.checkSkillUpdates,
    updateSkill: api.updateSkill,
  }
})
vi.mock('@lucky/client-runtime/apis/providers.js', () => ({
  providerCatalog: api.providerCatalog,
  providerSources: api.providerSources,
  providerCatalogDetail: api.providerCatalogDetail,
}))
vi.mock('@lucky/client-runtime/stores/ui-store.js', () => ({
  useUIActions: () => ({ toast: ui.toast }),
}))

const { HubSearch } = await import('@lucky/ui-settings-tools/tools/hub-search.js')

const OFFICIAL: RegistrySource = {
  id: 'mcp-official',
  kind: 'mcp',
  name: 'MCP Registry · official',
  baseUrl: 'https://registry.modelcontextprotocol.io',
  builtin: true,
  adapter: 'official',
}
const CATALOG: RegistrySource = {
  id: 'mcp-catalog',
  kind: 'mcp',
  name: 'Built-in MCP catalog',
  baseUrl: '',
  builtin: true,
  adapter: 'catalog',
}
const PROVIDER: RegistrySource = {
  id: 'acme',
  kind: 'provider',
  name: 'Acme',
  baseUrl: 'https://api.acme.test',
  builtin: true,
  adapter: 'openai',
}

function hit(overrides: Partial<RegistryHit> & Pick<RegistryHit, 'id' | 'name'>): RegistryHit {
  return {
    identifier: overrides.id,
    registryId: 'mcp-official',
    source: overrides.id,
    trust: 'community',
    description: 'description',
    spec: { url: 'https://example.test/mcp' },
    transport: 'http',
    ...overrides,
  }
}

function providerHit(id: string): CatalogHit {
  return {
    providerId: 'acme',
    providerName: 'Acme',
    baseUrl: 'https://api.acme.test',
    api: 'openai',
    model: { id, name: id, input: ['text'], toolCall: true },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

type SearchResponse = { results: RegistryHit[]; errors: SearchSourceError[] }

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  await flush()
}

function setQuery(value: string): void {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
}

function ok(results: RegistryHit[], errors: SearchSourceError[] = []): SearchResponse {
  return { results, errors }
}

beforeEach(() => {
  vi.useFakeTimers()
  api.mcpSources.mockResolvedValue([OFFICIAL, CATALOG])
  api.skillSources.mockResolvedValue([])
  api.providerSources.mockResolvedValue([PROVIDER])
  api.searchMcp.mockResolvedValue(ok([]))
  api.searchSkills.mockResolvedValue(ok([]))
  api.checkSkillUpdates.mockResolvedValue({})
  api.updateSkill.mockResolvedValue({ ok: true })
  api.providerCatalog.mockResolvedValue({ results: [], total: 0 })
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('HubSearch', () => {
  it('debounces input and shows the 2-char prompt without searching', async () => {
    render(<HubSearch kind="mcp" placeholder="搜索 MCP" />)
    await flush()

    setQuery('g')
    expect(screen.getByText('输入至少 2 个字符', { selector: '.ui-empty-title' })).toBeTruthy()
    await advance(500)
    expect(api.searchMcp).not.toHaveBeenCalled()

    setQuery('gi')
    await advance(100)
    setQuery('git')
    await advance(299)
    expect(api.searchMcp).not.toHaveBeenCalled()
    await advance(1)
    expect(api.searchMcp).toHaveBeenCalledTimes(1)
    expect(api.searchMcp).toHaveBeenCalledWith('git')
  })

  it('shows the skeleton with no results, keeps old results dimmed while fetching, and drops stale replies', async () => {
    const pending = new Map<string, ReturnType<typeof deferred<SearchResponse>>>()
    api.searchMcp.mockImplementation((q: string) => {
      const d = deferred<SearchResponse>()
      pending.set(q, d)
      return d.promise
    })
    const view = render(<HubSearch kind="mcp" placeholder="搜索 MCP" />)
    await flush()

    setQuery('git')
    await advance(300)
    expect(api.searchMcp).toHaveBeenCalledWith('git')
    expect(view.container.firstElementChild?.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('status', { name: '加载中' })).toBeTruthy()
    expect(view.container.querySelectorAll('.hit-card.is-skeleton')).toHaveLength(2)

    await act(async () => {
      pending.get('git')!.resolve(ok([hit({ id: 'git', name: 'git-mcp' })]))
      await Promise.resolve()
    })
    await flush()
    expect(screen.getByText('git-mcp')).toBeTruthy()
    expect(view.container.querySelectorAll('.hit-card.is-skeleton')).toHaveLength(0)
    expect(view.container.querySelector('.hit-list')?.className).toBe('hit-list')

    // Next query: old results stay mounted (no skeleton, dimmed) during debounce/fetch.
    setQuery('sql')
    expect(screen.getByText('git-mcp')).toBeTruthy()
    expect(view.container.querySelectorAll('.hit-card.is-skeleton')).toHaveLength(0)
    expect(view.container.querySelector('.hit-list')?.className).not.toBe('hit-list')
    expect(view.container.firstElementChild?.getAttribute('aria-busy')).toBe('true')

    await advance(300)
    expect(api.searchMcp).toHaveBeenCalledWith('sql')
    // Query changes again before 'sql' lands: its reply must be ignored.
    setQuery('bash')
    await advance(300)
    expect(api.searchMcp).toHaveBeenCalledWith('bash')
    await act(async () => {
      pending.get('bash')!.resolve(ok([hit({ id: 'bash', name: 'bash-mcp' })]))
      await Promise.resolve()
    })
    await flush()
    expect(screen.getByText('bash-mcp')).toBeTruthy()
    await act(async () => {
      pending.get('sql')!.resolve(ok([hit({ id: 'sql', name: 'sql-mcp' })]))
      await Promise.resolve()
    })
    await flush()
    expect(screen.queryByText('sql-mcp')).toBeNull()
    expect(screen.getByText('bash-mcp')).toBeTruthy()
    expect(view.container.firstElementChild?.getAttribute('aria-busy')).toBe('false')
  })

  it('keeps partial results with a warning banner and retries immediately', async () => {
    const error: SearchSourceError = {
      registryId: 'mcp-official',
      source: 'MCP Registry · official',
      message: 'MCP Registry · official: HTTP 503 Service Unavailable',
    }
    api.searchMcp
      .mockResolvedValueOnce(ok([hit({ id: 'linear', name: 'linear', registryId: 'mcp-catalog', trust: 'builtin' })], [error]))
      .mockResolvedValueOnce(ok([hit({ id: 'n8n', name: 'n8n', registryId: 'mcp-catalog', trust: 'builtin' })]))

    render(<HubSearch kind="mcp" placeholder="搜索 MCP" />)
    await flush()
    setQuery('linear')
    await advance(300)

    expect(screen.getByText('linear')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('HTTP 503')
    expect(screen.queryByText('没有匹配结果')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await advance(1)

    expect(api.searchMcp).toHaveBeenCalledTimes(2)
    expect(screen.getByText('n8n')).toBeTruthy()
    expect(screen.queryByText('linear')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows an error state instead of "no results" when every source fails', async () => {
    api.searchMcp.mockResolvedValue(ok([], [
      { registryId: 'mcp-official', source: 'MCP Registry · official', message: 'MCP Registry · official: HTTP 503' },
      { registryId: 'mcp-catalog', source: 'Built-in MCP catalog', message: 'Built-in MCP catalog: boom' },
    ]))
    render(<HubSearch kind="mcp" placeholder="搜索 MCP" />)
    await flush()
    setQuery('github')
    await advance(300)

    expect(screen.getByText('来源不可达', { selector: '.ui-empty-title' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('HTTP 503')
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
    expect(screen.queryByText('没有匹配结果')).toBeNull()
  })

  it('distinguishes no-match, sources-loading, sources-empty, and sources-error', async () => {
    render(<HubSearch kind="mcp" placeholder="搜索 MCP" />)
    await flush()
    setQuery('zz')
    await advance(300)
    expect(screen.getByText('没有匹配结果', { selector: '.ui-empty-title' })).toBeTruthy()
    cleanup()

    api.mcpSources.mockReturnValue(new Promise<RegistrySource[]>(() => {}))
    render(<HubSearch kind="mcp" placeholder="搜索 MCP" />)
    setQuery('zz')
    await advance(300)
    expect(screen.getByText('正在加载来源', { selector: '.ui-empty-title' })).toBeTruthy()
    cleanup()

    api.mcpSources.mockResolvedValue([])
    render(<HubSearch kind="mcp" placeholder="搜索 MCP" />)
    await flush()
    setQuery('zz')
    await advance(300)
    expect(screen.getByText('无可用来源', { selector: '.ui-empty-title' })).toBeTruthy()
    cleanup()

    api.mcpSources.mockRejectedValue(new Error('sources offline'))
    render(<HubSearch kind="mcp" placeholder="搜索 MCP" />)
    await flush()
    setQuery('zz')
    await advance(300)
    expect(screen.getByText('来源加载失败', { selector: '.ui-empty-title' })).toBeTruthy()
    expect(screen.getByText('sources offline')).toBeTruthy()
  })

  it('clear resets the query, results, and in-flight replies', async () => {
    const pending = deferred<SearchResponse>()
    api.searchMcp.mockReturnValue(pending.promise)
    render(<HubSearch kind="mcp" placeholder="搜索 MCP" />)
    await flush()
    setQuery('git')
    await advance(300)
    expect(api.searchMcp).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '清空搜索' }))
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('')
    await act(async () => {
      pending.resolve(ok([hit({ id: 'git', name: 'git-mcp' })]))
      await Promise.resolve()
    })
    await flush()
    expect(screen.queryByText('git-mcp')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('provider load-more fires once when the sentinel intersects twice and ignores stale pages', async () => {
    const observers: Array<{ cb: (entries: Array<{ isIntersecting: boolean }>) => void; active: boolean }> = []
    class MockIntersectionObserver {
      private readonly entry: { cb: (entries: Array<{ isIntersecting: boolean }>) => void; active: boolean }
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        this.entry = { cb, active: true }
        observers.push(this.entry)
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void { this.entry.active = false }
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
    const trigger = (): void => {
      for (const o of [...observers]) if (o.active) o.cb([{ isIntersecting: true }])
    }

    const page2 = deferred<{ results: CatalogHit[]; total: number }>()
    api.providerCatalog.mockImplementation((q: string, _src: string, opts: { offset?: number }) => {
      if (q === 'ab') {
        if ((opts.offset ?? 0) === 0) return Promise.resolve({ results: [providerHit('model-a')], total: 2 })
        return page2.promise
      }
      return Promise.resolve({ results: [providerHit('model-c')], total: 1 })
    })

    render(<HubSearch kind="provider" placeholder="搜索 model" />)
    await flush()
    setQuery('ab')
    await advance(300)
    expect(screen.getByText('model-a')).toBeTruthy()
    expect(api.providerCatalog).toHaveBeenCalledWith('ab', 'acme', { limit: 60, offset: 0 })

    await act(async () => {
      trigger()
      trigger()
      await Promise.resolve()
    })
    expect(api.providerCatalog.mock.calls.filter(c => c[2]?.offset === 1)).toHaveLength(1)

    // A new query invalidates the in-flight page-2 request.
    setQuery('cd')
    await advance(300)
    expect(screen.getByText('model-c')).toBeTruthy()
    await act(async () => {
      page2.resolve({ results: [providerHit('model-b')], total: 2 })
      await Promise.resolve()
    })
    await flush()
    expect(screen.queryByText('model-b')).toBeNull()
    expect(screen.getByText('model-c')).toBeTruthy()
  })

  it('shows an update action for an installed skill hit with an upstream change and updates it', async () => {
    api.skillSources.mockResolvedValue([
      { id: 'skills.sh', kind: 'skill', name: 'skills.sh', baseUrl: 'https://skills.sh', builtin: true, adapter: 'skillsh' },
    ])
    api.searchSkills.mockResolvedValue(ok([
      hit({ id: 'anthropics/skills/pdf', name: 'pdf', registryId: 'skills.sh', source: 'anthropics/skills' }),
    ]))
    api.checkSkillUpdates.mockResolvedValue({ pdf: { name: 'pdf', updateAvailable: true } })
    api.updateSkill.mockResolvedValue({ ok: true })
    const onUpdated = vi.fn()
    render(
      <HubSearch
        kind="skill"
        placeholder="搜索 Skill"
        installedKeys={new Set(['anthropics/skills/pdf'])}
        installedSkills={[{ name: 'pdf', source: 'anthropics/skills' }]}
        onUpdated={onUpdated}
      />,
    )
    await flush()
    setQuery('pdf')
    await advance(300)
    await flush()

    expect(api.checkSkillUpdates).toHaveBeenCalledWith(['pdf'])
    await flush()
    const updateBtn = screen.getByRole('button', { name: '更新 pdf' })
    expect(updateBtn.querySelector('svg')).toBeTruthy()
    expect(updateBtn.textContent).toBe('')
    expect(screen.queryByText('Installed')).toBeNull()
    await act(async () => {
      fireEvent.click(updateBtn)
      await Promise.resolve()
      await Promise.resolve()
    })
    await flush()
    expect(api.updateSkill).toHaveBeenCalledExactlyOnceWith('pdf')
    expect(onUpdated).toHaveBeenCalledExactlyOnceWith('pdf')
    expect(ui.toast).toHaveBeenCalledWith('「pdf」更新成功', 2600, undefined, 'success')
    expect(screen.getByText('已安装')).toBeTruthy()
  })

  it('keeps the installed badge when the installed skill is current', async () => {
    api.skillSources.mockResolvedValue([
      { id: 'skills.sh', kind: 'skill', name: 'skills.sh', baseUrl: 'https://skills.sh', builtin: true, adapter: 'skillsh' },
    ])
    api.searchSkills.mockResolvedValue(ok([
      hit({ id: 'anthropics/skills/pdf', name: 'pdf', registryId: 'skills.sh', source: 'anthropics/skills' }),
    ]))
    api.checkSkillUpdates.mockResolvedValue({ pdf: { name: 'pdf', updateAvailable: false } })
    render(
      <HubSearch
        kind="skill"
        placeholder="搜索 Skill"
        installedKeys={new Set(['anthropics/skills/pdf'])}
        installedSkills={[{ name: 'pdf', source: 'anthropics/skills' }]}
      />,
    )
    await flush()
    setQuery('pdf')
    await advance(300)
    await flush()
    expect(screen.getByText('已安装')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '更新 pdf' })).toBeNull()
  })

  it('shows a subtle check failure status for installed hits without offering an update', async () => {
    api.skillSources.mockResolvedValue([
      { id: 'skills.sh', kind: 'skill', name: 'skills.sh', baseUrl: 'https://skills.sh', builtin: true, adapter: 'skillsh' },
    ])
    api.searchSkills.mockResolvedValue(ok([
      hit({ id: 'anthropics/skills/pdf', name: 'pdf', registryId: 'skills.sh', source: 'anthropics/skills' }),
    ]))
    api.checkSkillUpdates.mockRejectedValue(new Error('network down'))
    render(
      <HubSearch
        kind="skill"
        placeholder="搜索 Skill"
        installedKeys={new Set(['anthropics/skills/pdf'])}
        installedSkills={[{ name: 'pdf', source: 'anthropics/skills' }]}
      />,
    )
    await flush()
    setQuery('pdf')
    await advance(300)
    await flush()
    const status = screen.getByText('更新检查失败')
    expect(status.getAttribute('title')).toContain('network down')
    expect(status.className).toContain('ui-badge-outline')
    expect(status.className).not.toContain('outline-error')
    expect(screen.getByText('已安装')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '更新 pdf' })).toBeNull()
  })

  it('renders a dotted pulse instead of the breathing glyph in search status text', async () => {
    const pending = deferred<SearchResponse>()
    api.searchSkills.mockReturnValue(pending.promise)
    const view = render(<HubSearch kind="skill" placeholder="搜索 Skill" />)
    await flush()
    setQuery('pdf')
    await advance(300)
    const meta = view.container.querySelector('.skills-zone-meta')
    expect(meta?.querySelector('.ui-loading-inline')).toBeTruthy()
    expect(meta?.querySelector('.ui-loading-glyph')).toBeNull()
    expect(meta?.querySelectorAll('i')).toHaveLength(3)
    expect(meta?.textContent).toContain('搜索中')
    await act(async () => {
      pending.resolve(ok([]))
      await Promise.resolve()
    })
    await flush()
  })
})
