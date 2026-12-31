// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { PanelActivationProvider, usePanelActive, useRefreshOnActivate } from '@lucky/ui-settings/panels.js'

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

function Probe({ refresh }: { refresh: () => void }): React.JSX.Element {
  useRefreshOnActivate(refresh)
  return <span>{usePanelActive() ? 'active' : 'inactive'}</span>
}

function ActiveProbe(): React.JSX.Element {
  return <span>{String(usePanelActive())}</span>
}

describe('PanelActivationProvider', () => {
  it('defaults to active outside a provider', () => {
    render(<ActiveProbe />)
    expect(screen.getByText('true')).toBeTruthy()
  })

  it('does not refresh on initial mount, fires only on inactive → active transitions, and uses the latest callback', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(
      <PanelActivationProvider active>
        <Probe refresh={first} />
      </PanelActivationProvider>,
    )
    expect(first).not.toHaveBeenCalled()
    expect(screen.getByText('active')).toBeTruthy()

    // Plain re-renders (even with a new callback) are not activations.
    rerender(
      <PanelActivationProvider active>
        <Probe refresh={second} />
      </PanelActivationProvider>,
    )
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()

    // Hide → show refreshes with the latest callback, once.
    rerender(
      <PanelActivationProvider active={false}>
        <Probe refresh={second} />
      </PanelActivationProvider>,
    )
    expect(screen.getByText('inactive')).toBeTruthy()
    expect(second).not.toHaveBeenCalled()

    const third = vi.fn()
    rerender(
      <PanelActivationProvider active>
        <Probe refresh={third} />
      </PanelActivationProvider>,
    )
    expect(third).toHaveBeenCalledOnce()
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()

    rerender(
      <PanelActivationProvider active>
        <Probe refresh={third} />
      </PanelActivationProvider>,
    )
    expect(third).toHaveBeenCalledOnce()
  })

  it('refreshes when a panel mounted inactive is first shown', () => {
    const refresh = vi.fn()
    const { rerender } = render(
      <PanelActivationProvider active={false}>
        <Probe refresh={refresh} />
      </PanelActivationProvider>,
    )
    expect(refresh).not.toHaveBeenCalled()
    rerender(
      <PanelActivationProvider active>
        <Probe refresh={refresh} />
      </PanelActivationProvider>,
    )
    expect(refresh).toHaveBeenCalledOnce()
  })
})
