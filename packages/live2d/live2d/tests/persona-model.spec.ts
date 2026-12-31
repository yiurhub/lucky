import { describe, expect, it } from 'vitest'
import { personaHasLive2dModel, personaModelId } from '@lucky/live2d/persona-model.js'

const models = [{ id: 'models/alpha' }, { id: 'demo' }, { id: 'nested/inner' }]

function persona(id: string, live2d_model?: string): { id: string; live2d_model?: string } {
  return live2d_model === undefined ? { id } : { id, live2d_model }
}

describe('persona live2d model matching', () => {
  it('resolves the bound live2d_model first and falls back to the persona id when empty', () => {
    expect(personaModelId(persona('lucky', 'models/alpha'))).toBe('models/alpha')
    expect(personaModelId(persona('demo', ''))).toBe('demo')
    expect(personaModelId(persona('lucky'))).toBe('lucky')
    expect(personaModelId(persona('x', '  models/alpha  '))).toBe('models/alpha')
    expect(personaModelId(persona('x', 'models\\alpha'))).toBe('models/alpha')
  })

  it('matches a bound model only when that model is installed', () => {
    expect(personaHasLive2dModel(persona('any', 'models/alpha'), models)).toBe(true)
    expect(personaHasLive2dModel(persona('any', 'missing/model'), models)).toBe(false)
  })

  it('auto-matches by persona id when no model is bound', () => {
    expect(personaHasLive2dModel(persona('demo'), models)).toBe(true)
    expect(personaHasLive2dModel(persona('nested', ''), models)).toBe(true)
    expect(personaHasLive2dModel(persona('other'), models)).toBe(false)
  })

  it('does not fall back to the persona id when a bound model is missing', () => {
    expect(personaHasLive2dModel(persona('demo', 'missing/model'), models)).toBe(false)
  })

  it('matches a directory whose child holds the manifest, without prefix overreach', () => {
    expect(personaHasLive2dModel(persona('any', 'models'), models)).toBe(true)
    expect(personaHasLive2dModel(persona('any', 'mod'), models)).toBe(false)
  })

  it('rejects missing personas and empty model lists', () => {
    expect(personaHasLive2dModel(null, models)).toBe(false)
    expect(personaHasLive2dModel(undefined, models)).toBe(false)
    expect(personaHasLive2dModel(persona('lucky'), [])).toBe(false)
  })
})
