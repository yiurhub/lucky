import { describe, expect, it } from 'vitest'
import { ASK_DEFAULTS, mergeAskConfig } from '@lucky/contracts/ask-config.js'
import { APPROVAL_DEFAULTS } from '@lucky/contracts/approval-config.js'

describe('ask/approval default copy', () => {
  it('keeps contract defaults locale-neutral (no CJK, no bilingual parentheses, no locale-bound titles)', () => {
    for (const value of Object.values(ASK_DEFAULTS.copy)) {
      expect(value).not.toMatch(/[\u4e00-\u9fff]/u)
      expect(value).not.toMatch(/\S+\s*\(\S+\)/u)
    }
    expect(ASK_DEFAULTS.window.title).toBe('Lucky')
    expect(APPROVAL_DEFAULTS.window.title).toBe('Lucky')
  })

  it('keeps a persona copy override working over the localized defaults', () => {
    const merged = mergeAskConfig(ASK_DEFAULTS, { copy: { asidePending: 'Custom aside' } })
    expect(merged.copy.asidePending).toBe('Custom aside')
    expect(merged.copy.asideIdle).toBe(ASK_DEFAULTS.copy.asideIdle)
  })
})
