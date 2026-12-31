import { describe, expect, it } from 'vitest'
import { resolveWindowTitle, windowTitle } from '@lucky/ui-window/window-title.js'

describe('window title query param', () => {
  it('reads the declared window title from the document URL', () => {
    expect(windowTitle('?window=console&title=%E6%8E%A7%E5%88%B6%E5%8F%B0')).toBe('控制台')
  })

  it('returns undefined when the URL carries no title', () => {
    expect(windowTitle('?window=example')).toBeUndefined()
    expect(windowTitle('?window=example&title=')).toBeUndefined()
    expect(windowTitle('')).toBeUndefined()
  })
})

describe('resolved window title', () => {
  it('prefers the shell-provided title and falls back to the localized window name', () => {
    expect(resolveWindowTitle('?window=console&title=%E6%8E%A7%E5%88%B6%E5%8F%B0', 'console')).toBe('控制台')
    expect(resolveWindowTitle('', '')).toBe('Lucky Live2D')
    expect(resolveWindowTitle('?window=example', 'example')).toBe('example')
  })
})
