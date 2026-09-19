/** Update preparation failures whose cause is safe to show separately from the
 *  recovery guidance (dsh desktop's `update-error`). */

import type { DesktopUpdatePreparationFailureKind } from '@lucky/contracts/update.js'

export class DesktopUpdatePreparationError extends Error {
  /**
   * @param kind - Stable preparation cause shared by every presentation.
   * @param message - Recovery guidance for the user.
   * @param technicalDetails - Main-owned facts, excluding raw subprocess output and credentials.
   */
  constructor(
    readonly kind: DesktopUpdatePreparationFailureKind,
    message: string,
    readonly technicalDetails?: string,
  ) {
    super(message)
  }
}
