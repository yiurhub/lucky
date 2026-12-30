/** The single source of truth for default values — hermes `DEFAULT_CONFIG`
 *  equivalent. Defaults used to be scattered across Zod `.default()` calls in
 *  `schemas.ts` (the "hardcoded/low" state); they now live here as one explicit,
 *  documented object. Zod validates; this provides.
 *
 *  A factory (not a const): each call returns a fresh object callers can
 *  mutate freely (hermes deep-copies `DEFAULT_CONFIG` for the same reason). */
import type { LuckyConfig } from './schemas.js'

export function createDefaultConfig(): LuckyConfig {
  return {
    api: { port: 14521 },
    agent: { runtime: 'dsh' },
    /** `tts.primary` names the active engine; the default TTS plugin's `edge`
     *  channel is the default until the user picks another. Empty `stt` uses
     *  the first registered STT provider and its default model. Empty `cwd` =
     *  conversations without their own working directory keep the backend
     *  process cwd. */
    defaults: {
      tts: {
        primary: 'edge',
        engines: { edge: { provider: 'edge' } },
      },
      stt: {},
      cwd: '',
    },
  }
}
