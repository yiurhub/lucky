import { describe, expect, it } from 'vitest'
import { windowBootPolicy } from '@lucky/ui-window/window-boot.js'
import type { ClientPluginModule } from '@lucky/client-runtime/plugins/host.js'

const plugin = (): ClientPluginModule => ({ apply: () => {} })
const rows = [
  { id: 'theme', windows: ['*'], load: async () => plugin() },
  { id: 'console', windows: ['console'], load: async () => plugin() },
  { id: 'ask', windows: ['ask'], load: async () => plugin() },
]

describe('windowBootPolicy', () => {
  it('boots wildcard and matching built-ins and defers installed bundles behind a built-in window', () => {
    const policy = windowBootPolicy(rows, 'console', ['ask'])
    expect(policy.selected.map(row => row.id)).toEqual(['theme', 'console'])
    expect(policy).toMatchObject({
      windowName: 'console',
      hasBuiltinWindow: true,
      thirdParty: true,
      deferThirdParty: true,
    })
  })

  it('keeps shell-owned windows free of installed bundles', () => {
    const policy = windowBootPolicy(rows, 'ask', ['ask'])
    expect(policy.selected.map(row => row.id)).toEqual(['theme', 'ask'])
    expect(policy.thirdParty).toBe(false)
    expect(policy.deferThirdParty).toBe(false)
  })

  it('waits for installed bundles on a plugin-declared window with no built-in mount', () => {
    const policy = windowBootPolicy(rows, 'sample', [])
    expect(policy.selected.map(row => row.id)).toEqual(['theme'])
    expect(policy).toMatchObject({
      hasBuiltinWindow: false,
      thirdParty: true,
      deferThirdParty: false,
    })
  })
})
