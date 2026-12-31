// Avatar decision rules for the persona editor: click mode and save source.
import { describe, expect, it } from 'vitest'
import {
  avatarClickMode,
  previewPose,
  resolveAvatarSavePlan,
  zoomPreviewView,
  type PreviewMetrics,
} from '@lucky/ui-settings-personas/avatar.js'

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

describe('preview framing math', () => {
  it('centres the whole model in the fullscreen viewport by default', () => {
    const met: PreviewMetrics = { w: 1000, h: 800, base: 0.2 }
    const pose = previewPose(met, 1, { x: 0, y: 0 })
    expect(pose.scale).toBeCloseTo(0.2)
    expect(pose.x).toBeCloseTo(500)
    expect(pose.y).toBeCloseTo(400)
  })

  it('applies pan on top of the viewport centre and scales zoom about it', () => {
    const met: PreviewMetrics = { w: 1000, h: 800, base: 0.2 }
    const pose = previewPose(met, 2, { x: 30, y: -20 })
    expect(pose.scale).toBeCloseTo(0.4)
    expect(pose.x).toBeCloseTo(530)
    expect(pose.y).toBeCloseTo(380)
  })

  it('keeps the point under the cursor fixed while wheel-zooming', () => {
    const met: PreviewMetrics = { w: 1000, h: 800, base: 0.2 }
    const pan = { x: 10, y: -5 }
    const px = 60
    const py = -40
    const next = 1.5
    const project = (z: number, p: { x: number; y: number }): { x: number; y: number } => {
      const pose = previewPose(met, z, p)
      const scale = met.base * z
      return { x: (px - (pose.x - met.w / 2)) / scale, y: (py - (pose.y - met.h / 2)) / scale }
    }
    const before = project(1, pan)
    const nextPan = zoomPreviewView(1, pan, next, px, py)
    const after = project(next, nextPan)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
  })
})
