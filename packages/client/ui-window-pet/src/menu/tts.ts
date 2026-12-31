/** Pet menu: voice/TTS flyout. */
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { getChatSnapshot } from '@lucky/client-runtime/stores/index.js'
import { shell } from '@lucky/client-runtime/host.js'
import { flyoutState } from '@lucky/client-runtime/events/flyout-channel.js'
import { t } from './locales.js'

export const name = 'pet-menu:tts'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.petActions.register('core:tts', {
    order: 20,
    label: () => t('menu.voice'),
    icon: context => context.ttsEnabled ? 'voice-on' : 'voice-off',
    run: () => {
      const chat = getChatSnapshot()
      flyoutState('tts', {
        ttsEnabled: chat.ttsEnabled,
        autoPlayTTS: chat.autoPlayTTS,
        voiceVolume: chat.ttsVolume,
        voiceSpeed: chat.ttsSpeed,
      })
      void shell?.flyout.open({ kind: 'tts' })
    },
  }))
}
