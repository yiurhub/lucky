// Pure expression-definition and motion-target resolution rules.
import { describe, expect, it } from 'vitest'
import {
  resolveExpressionDefinitions,
  resolveMotionTarget,
} from '@lucky/live2d-stage/resolvers.js'

describe('resolveExpressionDefinitions', () => {
  it('prefers exact configured name/file definitions', () => {
    expect(resolveExpressionDefinitions(
      [{ name: 'smile', file: 'Expressions/Smile.exp3.json' }],
      ['smile'],
      [{ Name: 'smile', File: 'smile.exp3.json' }],
    )).toEqual([{ Name: 'smile', File: 'Expressions/Smile.exp3.json' }])
  })

  it('resolves configured names against the model declarations before inferring', () => {
    expect(resolveExpressionDefinitions(
      [],
      ['smile', 'wink'],
      [
        { Name: 'smile', File: 'Expressions/Smile.exp3.json' },
        { Name: 'extra', File: 'Extra.exp3.json' },
      ],
    )).toEqual([
      { Name: 'smile', File: 'Expressions/Smile.exp3.json' },
      { Name: 'wink', File: 'wink.exp3.json' },
      { Name: 'extra', File: 'Extra.exp3.json' },
    ])
  })

  it('keeps the model declarations when no config expressions are given', () => {
    expect(resolveExpressionDefinitions(
      [],
      [],
      [{ Name: 'smile', File: 'Expressions/Smile.exp3.json' }],
    )).toEqual([{ Name: 'smile', File: 'Expressions/Smile.exp3.json' }])
  })
})

describe('resolveMotionTarget', () => {
  const defs = {
    Idle: [{ File: 'idle.motion3.json' }],
    Tap: [{ File: 'tap0.motion3.json' }, { File: 'tap1.motion3.json' }],
    Empty: [],
  }

  it('keeps a valid group and index', () => {
    expect(resolveMotionTarget(defs, 'Tap', 1)).toEqual({ group: 'Tap', index: 1 })
  })

  it('resolves loose empty-group motions to the model first real group', () => {
    expect(resolveMotionTarget(defs, '', 0)).toEqual({ group: 'Idle', index: 0 })
    expect(resolveMotionTarget({ '': [{ File: 'a.motion3.json' }] }, '', 0)).toEqual({ group: '', index: 0 })
  })

  it('falls back for unknown groups and out-of-range indices', () => {
    expect(resolveMotionTarget(defs, 'Missing', 1)).toEqual({ group: 'Idle', index: 0 })
    expect(resolveMotionTarget(defs, 'Tap', 9)).toEqual({ group: 'Tap', index: 0 })
    expect(resolveMotionTarget(defs, 'Tap', -1)).toEqual({ group: 'Tap', index: 0 })
  })

  it('keeps an omitted index undefined so the SDK starts a random motion', () => {
    expect(resolveMotionTarget(defs, 'Tap')).toEqual({ group: 'Tap', index: undefined })
    expect(resolveMotionTarget(defs, '')).toEqual({ group: 'Idle', index: undefined })
  })

  it('returns null when the model exposes no motions', () => {
    expect(resolveMotionTarget({}, 'Idle', 0)).toBeNull()
    expect(resolveMotionTarget({ Empty: [] }, 'Idle', 0)).toBeNull()
    expect(resolveMotionTarget(undefined, 'Idle', 0)).toBeNull()
  })
})
