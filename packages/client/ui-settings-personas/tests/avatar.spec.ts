// Avatar decision rules for the persona editor: click mode and save source.
import { describe, expect, it } from 'vitest'
import { avatarClickMode, resolveAvatarSavePlan } from '@lucky/ui-settings-personas/avatar.js'

describe('persona avatar click mode', () => {
  it('opens upload without a matched model', () => {
    expect(avatarClickMode(false)).toBe('upload')
  })

  it('opens the model preview with a matched model', () => {
    expect(avatarClickMode(true)).toBe('preview')
  })
})

describe('persona avatar save plan', () => {
  it('saves a DIY upload/shot regardless of existing avatar or model', () => {
    expect(resolveAvatarSavePlan({ diyAvatar: 'data:image/png;base64,AA==', existingAvatar: true, hasModel: true }))
      .toEqual({ kind: 'diy', dataUrl: 'data:image/png;base64,AA==' })
    expect(resolveAvatarSavePlan({ diyAvatar: 'data:image/png;base64,AA==', existingAvatar: false, hasModel: false }))
      .toEqual({ kind: 'diy', dataUrl: 'data:image/png;base64,AA==' })
  })

  it('keeps an existing avatar instead of auto-capturing', () => {
    expect(resolveAvatarSavePlan({ diyAvatar: null, existingAvatar: true, hasModel: true }))
      .toEqual({ kind: 'keep' })
    expect(resolveAvatarSavePlan({ diyAvatar: null, existingAvatar: true, hasModel: false }))
      .toEqual({ kind: 'keep' })
  })

  it('captures only when a model matched and no avatar exists', () => {
    expect(resolveAvatarSavePlan({ diyAvatar: null, existingAvatar: false, hasModel: true }))
      .toEqual({ kind: 'capture' })
  })

  it('keeps when there is neither a model nor an avatar', () => {
    expect(resolveAvatarSavePlan({ diyAvatar: null, existingAvatar: false, hasModel: false }))
      .toEqual({ kind: 'keep' })
  })
})
