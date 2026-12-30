/** The voice vocabulary and engine-id mapping shared by the TTS service and
 *  provider plugins. Voice resolution itself lives on `TtsService`. */

/** Single voice entry. `id` is the provider-side identifier, `name` is the
 *  label the picker renders, and `description` is what that voice sounds like. */
export interface Voice {
  id: string
  name: string
  description?: string
}

/** The provider an engine id belongs to. Engine ids are `edge` or
 *  `"<providerId>/<modelId>"`; voices are keyed by provider, so the model
 *  suffix is stripped. */
export function providerFromEngine(engineId: string): string {
  const i = engineId.indexOf('/')
  return i > 0 ? engineId.slice(0, i) : engineId
}
