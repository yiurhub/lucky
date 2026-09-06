// TTS voice registry.
//
// The single source of truth at runtime is `Settings.ttsVoices`
// (persisted to ~/.lucky/live2d-config.json). `VOICES_BY_ENGINE`
// here is ONLY the built-in defaults that seed `ttsVoices` on
// first run — after that, every read goes through the settings
// field so the user's edits survive across restarts.
//
// `id` is what the engine receives as `:voice` in the body template;
// the engine validates at synthesis time but doesn't restrict the
// registry to "known" voices, so adding provider-specific ids not
// in this file is fine. `name` is the picker label — that's the
// only display field we need.

/** Single voice entry. `id` is the provider-side identifier; `name`
 *  is the human-readable label the picker renders. */
export interface StaticVoice {
  id: string;
  name: string;
}

/** Built-in defaults — seeded into `Settings.ttsVoices` on first
 *  run. Edit this to update the defaults new installs get; existing
 *  installs keep whatever's in their settings file. Keyed by
 *  provider id (`edge`, `minimax`, `openai`, ...). */
export const VOICES_BY_ENGINE: Record<string, readonly StaticVoice[]> = {
  edge: [
    { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓' },
    { id: 'zh-CN-YunxiNeural', name: '云希' },
    { id: 'zh-CN-YunjianNeural', name: '云健' },
    { id: 'zh-CN-XiaoyiNeural', name: '晓伊' },
  ],
  minimax: [
    { id: 'female-shaonv', name: '少女音' },
    { id: 'male-qn-jingying', name: '精英男声' },
  ],
};

/** Settings field shape for voices. Writable; stored on
 *  `Settings.ttsVoices`. This is the runtime registry — the
 *  picker reads from here, edits write back here. */
export type CustomVoices = Record<string, StaticVoice[]>;

/** Extract the provider id from a TTS engine id. Engine ids come in
 *  two shapes: the special-case `edge` (no `/`) and HTTP engines
 *  named as `<provider>/<model>` (e.g. `minimax/speech-2.8-hd`).
 *  Voices are keyed by PROVIDER, not engine — so we strip the
 *  model suffix to look up the registry. */
export function providerFromEngine(engineId: string): string {
  const i = engineId.indexOf('/');
  return i > 0 ? engineId.slice(0, i) : engineId;
}

/** Resolve the voice list for an engine from the runtime registry
 *  (`Settings.ttsVoices`). Falls back to the built-in
 *  `VOICES_BY_ENGINE` defaults when the user's registry is empty
 *  for this provider — without this fallback the preset editor's
 *  voice picker renders empty whenever the user wiped their custom
 *  list (or a non-edge provider was never seeded by the first-run
 *  migration). */
export function voicesFor(engineId: string, custom: CustomVoices | undefined): StaticVoice[] {
  const providerId = providerFromEngine(engineId);
  const customList = custom?.[providerId] ?? [];
  return customList.length > 0 ? [...customList] : [...(VOICES_BY_ENGINE[providerId] ?? [])];
}

/** Seed the runtime registry from the built-in defaults. Called by
 *  main/settings.ts on first run (no settings file) so the user
 *  has something to pick from; on subsequent runs the file is the
 *  source of truth and this is a no-op. */
export function defaultVoices(): CustomVoices {
  const out: CustomVoices = {};
  for (const [engineId, list] of Object.entries(VOICES_BY_ENGINE)) {
    out[engineId] = [...list];
  }
  return out;
}
