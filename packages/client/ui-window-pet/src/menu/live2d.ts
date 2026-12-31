/** Pet menu: shared Live2D functions — motion/expression picker and the
 *  expression-stack controls. Third-party Live2D features register into the
 *  same ctx.petActions entry. */
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { activeStage } from '@lucky/live2d-stage/stage.js'
import { shell } from '@lucky/client-runtime/host.js'
import { flyoutState } from '@lucky/client-runtime/events/flyout-channel.js'
import { t } from './locales.js'

export const name = 'pet-menu:live2d'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.petActions.register('live2d:models', {
    order: 30,
    label: () => t('menu.live2dModels'),
    icon: 'sparkles',
    run: (context) => {
      flyoutState('models', { personaId: context.personaId })
      void shell?.flyout.open({ kind: 'models' })
    },
  }))
  ctx.effect(() => ctx.petActions.register('live2d:expr-restore', {
    order: 31,
    label: () => t('menu.undoStack'),
    icon: 'undo',
    visible: () => (activeStage?.getExpressionHistoryDepth() ?? 0) > 0,
    run: () => { activeStage?.restoreLastExpressionStack() },
  }))
  ctx.effect(() => ctx.petActions.register('live2d:expr-reset', {
    order: 32,
    label: () => t('menu.resetStack'),
    icon: 'reset',
    visible: () => (activeStage?.getStackedExpressionCount() ?? 0) > 0,
    run: () => { activeStage?.resetExpressionStack() },
  }))
}
