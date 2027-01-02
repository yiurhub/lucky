// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  MarkdownText: ({ text }: { text: string }) => <div data-testid="markdown">{text}</div>,
}))

const { DocsPanel } = await import('@lucky/ui-settings-docs/docs-panel.js')

const manifest = {
  title: 'Lucky 插件开发',
  description: 'guide description',
  nav: [{ label: '指南', page: 'guide/intro' }],
  sections: [{
    id: 'guide',
    label: '指南',
    groups: [{
      label: '开始',
      pages: [
        { slug: 'guide/intro', label: '介绍', title: '介绍' },
        { slug: 'guide/next', label: '下一步', title: '下一步' },
      ],
    }],
  }],
  pages: [
    { slug: 'guide/intro', label: '介绍', title: '介绍', section: 'guide', markdown: '# 介绍\n\n正文 hello' },
    { slug: 'guide/next', label: '下一步', title: '下一步', section: 'guide', markdown: '# 下一步\n\n还有 world' },
  ],
}

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('DocsPanel', () => {
  it('renders the manifest natively with sidebar, search and link navigation, without an iframe', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 })))
    render(<DocsPanel />)

    expect(await screen.findByText(/# 介绍/)).toBeTruthy()
    expect(document.querySelector('iframe')).toBeNull()

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'world' } })
    await waitFor(() => { expect(screen.queryByRole('button', { name: '介绍' })).toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    expect(await screen.findByText(/# 下一步/)).toBeTruthy()
  })

  it('shows the localized error state with retry when the manifest is unavailable', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(manifest), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    render(<DocsPanel />)

    expect(await screen.findByText('文档加载失败')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText(/# 介绍/)).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
