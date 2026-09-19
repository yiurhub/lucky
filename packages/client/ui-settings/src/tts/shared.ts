// Shared helpers for the TTS panel sub-components — every sub-component
// (preset list, voice registry, editor, add modal) reads the same
// preset defaults and factory.

import { defaultTtsBody, type TtsPreset } from '@lucky/contracts/types.js'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'

export function defaultPreset(): TtsPreset {
  return { id: 'default', name: '默认音色', body: defaultTtsBody() }
}

export function newPreset(name: string): TtsPreset {
  return { id: randomUUID(), name, body: defaultTtsBody() }
}

export interface TtsEngineInfo {
  id: string
  displayName: string
  providerId: string
  modelId: string
  /** Backend-provided URL — present for HTTP engines, undefined for edge. */
  url?: string
}

export interface TtsProviderInfo {
  id: string
  baseUrl: string
}

export interface EnginesInfo {
  active: string
  engines: TtsEngineInfo[]
  providers: TtsProviderInfo[]
}
