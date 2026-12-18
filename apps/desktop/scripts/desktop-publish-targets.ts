/** Approved packaging targets and the payload names electron-builder emits for them. */
import type { DesktopAutoUpdateTarget } from './desktop-auto-update-environment.mjs'

/**
 * Name the updater payload emitted by electron-builder for a target.
 * @param version - Completed Desktop build version.
 * @param target - Release target.
 * @returns Versioned payload basename.
 */
export function desktopUpdatePayloadFilename(version: string, target: DesktopAutoUpdateTarget): string {
  const extension = target === 'win-x64' ? 'exe' : 'zip'
  return `lucky-${version}-${target}.${extension}`
}
