/** Native quit confirmation, dsh's policy: ask only when the Host reports
 *  active or scheduled tasks; a quit that interrupts nothing proceeds
 *  silently. A force path (installer/OS shutdown) bypasses the ask. */

import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { t, type DesktopMessageKey } from './locale.js'

/** One Host answer; unknown means the inspection failed and is treated as active. */
export interface QuitInspection {
  readonly activeTasks: boolean
  readonly scheduledTasks: boolean
}

type QuitPrompt = 'active' | 'scheduled' | 'both' | undefined

/**
 * Choose the confirmation copy for one inspection.
 * @param inspection - Host answer, or `unknown` when inspection failed.
 * @returns Which warning to show, or none to quit silently.
 */
export function resolveQuitPrompt(inspection: QuitInspection | 'unknown'): QuitPrompt {
  if (inspection === 'unknown') return 'active'
  if (inspection.activeTasks && inspection.scheduledTasks) return 'both'
  if (inspection.activeTasks) return 'active'
  if (inspection.scheduledTasks) return 'scheduled'
  return undefined
}

const COPY: Record<Exclude<QuitPrompt, undefined>, DesktopMessageKey> = {
  active: 'quit.detail.active',
  scheduled: 'quit.detail.scheduled',
  both: 'quit.detail.both',
}

interface Options {
  /** Start one Host inspection; undefined while no Host is ready. */
  readonly inspect: () => Promise<QuitInspection> | undefined
  readonly show: (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>
  /** Raise the open box when quit is requested again. */
  readonly focus: () => void
}

/** One quit decision at a time; repeated requests join the open box. */
export class DesktopQuitConfirmation {
  private pending: Promise<boolean> | undefined
  private disposed = false

  constructor(private readonly options: Options) {}

  /**
   * Decide whether the quit may proceed.
   * @returns true to quit now, false when the user cancelled or the quit was force-disposed.
   */
  confirm(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false)
    if (this.pending !== undefined) {
      this.options.focus()
      return this.pending
    }
    const pending = this.decide().finally(() => {
      if (this.pending === pending) this.pending = undefined
    })
    this.pending = pending
    return pending
  }

  /** A force path owns the quit; a pending decision resolves false. */
  dispose(): void {
    this.disposed = true
  }

  private async decide(): Promise<boolean> {
    const inspection = this.options.inspect()
    if (inspection === undefined) return true
    const prompt = resolveQuitPrompt(await inspection.catch(() => 'unknown' as const))
    if (this.disposed) return false
    if (prompt === undefined) return true
    const result = await this.options.show({
      type: 'warning',
      title: t('quit.title'),
      message: t('quit.message'),
      detail: t(COPY[prompt]),
      buttons: [t('quit.exit'), t('quit.cancel')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    // A force path (installer / OS shutdown) can dispose while the native box is open.
    // eslint-disable-next-line typescript/no-unnecessary-condition
    if (this.disposed) return false
    return result.response === 0
  }
}
