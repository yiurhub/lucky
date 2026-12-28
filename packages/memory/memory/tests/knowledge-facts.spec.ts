import { describe, expect, it } from 'vitest'
import { DEFAULT_FACTS } from '@lucky/memory/default-knowledge.js'

describe('default knowledge facts', () => {
  it('describes only current docs and notes, with no skill/MCP directory prompts', () => {
    expect(Object.keys(DEFAULT_FACTS).sort()).toEqual(['docs', 'memory'])
    const text = Object.values(DEFAULT_FACTS).join('\n')
    expect(text).not.toMatch(/available_skills|~\/\.lucky\/skills|mcp\.json/i)
  })
})
