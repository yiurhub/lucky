import type { Voice } from '@lucky/tts/voices.js'

/** Built-in voice tables the default plugin contributes per provider id. */
export const TTS_DEFAULT_VOICES: Record<string, readonly Voice[]> = {
  edge: [
    { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓' },
    { id: 'zh-CN-YunxiNeural', name: '云希' },
    { id: 'zh-CN-YunjianNeural', name: '云健' },
    { id: 'zh-CN-XiaoyiNeural', name: '晓伊' },
  ],
}
