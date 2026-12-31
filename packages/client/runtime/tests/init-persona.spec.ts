// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { Persona } from '@lucky/contracts/types.js'
import { resolveBoundPersona } from '@lucky/client-runtime/stores/init.js'

function persona(id: string): Persona {
  return { id, name: id } as Persona
}

describe('resolveBoundPersona', () => {
  it('resolves the session binding from the config map', () => {
    const list = [persona('lucky'), persona('demo')]
    expect(resolveBoundPersona(list, { main: 'demo' }, 'main')?.id).toBe('demo')
  })

  it('falls back to the built-in default for unbound sessions', () => {
    const list = [persona('demo'), persona('lucky')]
    expect(resolveBoundPersona(list, {}, 'other')?.id).toBe('lucky')
    expect(resolveBoundPersona(list, undefined, 'other')?.id).toBe('lucky')
  })

  it('falls back to the default when a bound persona is gone from disk', () => {
    const list = [persona('lucky')]
    expect(resolveBoundPersona(list, { main: 'deleted' }, 'main')?.id).toBe('lucky')
  })

  it('returns null when the default persona is not in the list yet', () => {
    expect(resolveBoundPersona([persona('demo')], undefined, 'main')).toBeNull()
    expect(resolveBoundPersona([], { main: 'missing' }, 'main')).toBeNull()
  })
})
