// Avatar rules for the persona editor: click mode (upload vs model preview),
// save-time source selection, upload conversion and the head-close-up frame
// grab used when a persona has a matched model but no avatar yet.
import type { StageController } from '@lucky/live2d-stage/stage.js'
import { t } from './locales.js'

/** Focus fraction of the model height kept at the centre of an avatar shot —
 *  the head's centre sits near the top of the model. */
export const AVATAR_HEAD_FOCUS = 0.1
/** Fit multiplier that crops the whole-body fit down to the head. */
export const AVATAR_FIT_SCALE = 2.8

export interface PreviewMetrics {
  /** Stage (canvas) size in logical pixels. */
  w: number
  h: number
  /** Whole-body fit scale for the fullscreen viewport. */
  base: number
}

export interface PointLike {
  x: number
  y: number
}

/** Model pose for the fullscreen preview: the whole model is fitted to the
 *  viewport and centred, with pan applied on top; zoom scales about that
 *  centre. The capture frame is a crop guide only and never shifts the model. */
export function previewPose(
  met: PreviewMetrics,
  zoom: number,
  pan: PointLike,
): { scale: number; x: number; y: number } {
  return {
    scale: met.base * zoom,
    x: met.w / 2 + pan.x,
    y: met.h / 2 + pan.y,
  }
}

/** New pan that keeps the viewport point under (px, py) — measured from the
 *  viewport centre — fixed while the zoom changes from `zoom` to `next`. */
export function zoomPreviewView(
  zoom: number,
  pan: PointLike,
  next: number,
  px: number,
  py: number,
): PointLike {
  const k = next / zoom
  return {
    x: px - k * (px - pan.x),
    y: py - k * (py - pan.y),
  }
}

export type AvatarClickMode = 'upload' | 'preview'

/** A persona with a matched Live2D model opens the model studio; one without
 *  opens the image picker. */
export function avatarClickMode(hasModel: boolean): AvatarClickMode {
  return hasModel ? 'preview' : 'upload'
}

export type AvatarSavePlan =
  | { kind: 'diy'; dataUrl: string }
  | { kind: 'capture' }
  | { kind: 'keep' }

/** Pick the avatar source for a save: a fresh upload/shot always wins, an
 *  existing avatar is never overwritten by a capture, and only a persona with
 *  a matched model falls back to the head-close-up snapshot. */
export function resolveAvatarSavePlan(input: {
  diyAvatar: string | null
  existingAvatar: boolean
  hasModel: boolean
}): AvatarSavePlan {
  if (input.diyAvatar) return { kind: 'diy', dataUrl: input.diyAvatar }
  if (input.existingAvatar) return { kind: 'keep' }
  return input.hasModel ? { kind: 'capture' } : { kind: 'keep' }
}

/** Decode an uploaded image file and re-encode it as a PNG data URL (the
 *  avatar store only accepts PNG). Longest edge is capped to keep files small. */
export async function fileToPngDataUrl(file: File): Promise<string> {
  const url = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = document.createElement('img')
      el.onload = () => { resolve(el) }
      el.onerror = () => { reject(new Error(t('avatar.readImageFailed'))) }
      el.src = url
    })
    const width = image.naturalWidth || image.width || 1
    const height = image.naturalHeight || image.height || 1
    const scale = Math.min(1, 512 / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error(t('avatar.processImageFailed'))
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Render the model off-screen framed on its head and return the PNG data URL.
 *  Best-effort: a failed stage boot or empty frame resolves to null. */
export async function captureModelAvatar(modelUrl: string): Promise<string | null> {
  const el = document.createElement('div')
  el.style.cssText = 'position:fixed;top:0;left:-10000px;width:320px;height:320px;overflow:hidden;pointer-events:none;'
  document.body.appendChild(el)
  let ctrl: StageController | null = null
  try {
    const { createStage } = await import('@lucky/live2d-stage/stage.js')
    ctrl = await createStage(el)
    const m = await ctrl.loadModel(modelUrl)
    // The stage re-fits once mesh bounds exist; re-measure and re-apply for a
    // few frames (mirroring the on-screen capture preview) before reading pixels.
    await new Promise<void>((resolve) => {
      let frames = 0
      const tick = (): void => {
        let iw = m.width
        let ih = m.height
        try {
          const b = m.getLocalBounds()
          if (b.width > 0 && b.height > 0) {
            iw = b.width
            ih = b.height
          }
        } catch {
          /* keep the model's own size */
        }
        const cw = Math.max(el.clientWidth, 1)
        const ch = Math.max(el.clientHeight, 1)
        const scale = Math.min(cw / (iw || 1), ch / (ih || 1)) * AVATAR_FIT_SCALE
        m.scale.set(scale)
        m.anchor.set(0.5, 0.5)
        m.x = cw / 2
        m.y = ch / 2 + ih * scale * (0.5 - AVATAR_HEAD_FOCUS)
        if (++frames >= 9) resolve()
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    const canvas = el.querySelector('canvas')
    if (!canvas) return null
    // The stage no longer keeps a preserved drawing buffer (that copy is a
    // full-frame cost every tick): draw synchronously, then read in this task.
    ctrl.renderNow()
    const dataUrl = canvas.toDataURL('image/png')
    return dataUrl.startsWith('data:image/png') ? dataUrl : null
  } catch {
    return null
  } finally {
    try {
      ctrl?.destroy()
    } catch {
      /* ignore teardown failure */
    }
    el.remove()
  }
}
