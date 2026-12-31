// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { Bubble, type BubbleMessage } from '@lucky/chat/bubble.js'

afterEach(() => { cleanup() })

describe('Bubble', () => {
  it('drives the dsh Think row shimmer through DisclosureRow when reasoning is running', () => {
    const msg: BubbleMessage = {
      id: 't1',
      text: 'Thinking',
      kind: 'thinking',
      think: 'first line\nsecond line',
      running: true,
    }
    const { container } = render(<Bubble msg={msg} indexFromNewest={0} />)
    const root = container.querySelector('[data-variant="think"]')
    expect(root?.getAttribute('data-state')).toBe('running')
    // DisclosureRow's TextShimmer is active: the sweep layer and its decorative
    // copy exist, and the summary carries the streaming mask hook.
    expect(container.querySelector('[data-shimmer="true"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-shimmer-text]').length).toBeGreaterThan(0)
    expect(container.querySelector('[data-streaming]')?.textContent).toContain('second line')
    expect(container.textContent).toContain('思考')
  })

  it('settles the Think row without the running shimmer or streaming mask', () => {
    const msg: BubbleMessage = {
      id: 't1',
      text: '',
      kind: 'thinking',
      think: 'first line\nsecond line',
    }
    const { container } = render(<Bubble msg={msg} indexFromNewest={0} />)
    expect(container.querySelector('[data-variant="think"]')?.getAttribute('data-state')).toBe('ok')
    expect(container.querySelector('[data-shimmer="true"]')).toBeNull()
    expect(container.querySelector('[data-streaming]')).toBeNull()
    expect(container.textContent).toContain('first line')
  })

  it('renders only the spoken markdown prefix and marks the sounding span for the TTS sweep', () => {
    const msg: BubbleMessage = {
      id: 'm1',
      text: 'Hello world. Second sentence.',
      speech: { revealTo: 12, current: 'Hello world.' },
    }
    const { container } = render(<Bubble msg={msg} indexFromNewest={0} />)
    const live = container.querySelector('span[class*="ttsLiveText"]')
    expect(live?.textContent).toBe('Hello world.')
    expect(container.textContent).toContain('Hello world.')
    expect(container.textContent).not.toContain('Second sentence.')
  })

  it('shows the thinking dots while a spoken bubble has revealed nothing yet', () => {
    const msg: BubbleMessage = {
      id: 'm1',
      text: 'Hello world.',
      speech: { revealTo: 0, current: null },
    }
    const { container } = render(<Bubble msg={msg} indexFromNewest={0} />)
    const dots = container.querySelector('[aria-label="正在思考"]')
    expect(dots).not.toBeNull()
    expect(dots?.querySelectorAll('i')).toHaveLength(3)
    expect(container.textContent).not.toContain('Hello world.')
  })

  it('renders a one-shot notice through the plain markdown path', () => {
    const msg: BubbleMessage = { id: 'n1', text: '**cron** done', kind: 'notice' }
    const { container } = render(<Bubble msg={msg} indexFromNewest={0} />)
    expect(container.querySelector('strong')?.textContent).toBe('cron')
  })
})
