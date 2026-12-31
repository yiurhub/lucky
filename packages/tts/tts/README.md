---
description: "The text-to-speech provider seam behind lucky's voice output: plugin registration, JSON engine routing, voice resolution and streaming delivery."
kind: "package-reference"
---

# @lucky/tts

English | [中文](README.zh.md)

## Summary

`@lucky/tts` is the Cordis service `ctx.tts`, lucky's unified TTS provider layer. It resolves engines from two sources — engines discovered by registered provider plugins and explicit JSON descriptors in `config.json` (`defaults.tts.engines`) routed by `provider` — and returns audio as a `ReadableStream<Uint8Array>` so synthesis streams with flat memory. It also owns the one resolution of *who speaks*: the voices a provider offers (the user's list when present, otherwise the table its plugin registered), the voice each engine speaks with, and the voice a turn is synthesized with (persona card → engine → provider default), with chat markdown stripped to a spoken script. The built-in Edge and generic HTTP implementations live in the default plugin `@lucky/tts-default`, not here. The package synthesizes only: no playback, no speech-to-text, no Live2D lip-sync.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

`ctx.tts` (`TtsService`, the package's default export) is the surface callers and provider plugins touch: `listEngines()` for the settings UI, `synthesize(engineId, data, signal)` for audio, `register(provider)` / `registerVoices(providerId, voices)` for plugins. An engine id is a descriptor key — `edge` or `"<providerId>/<modelId>"` for provider-backed engines — and is also what `defaults.tts.primary` stores.

### Mount and configure

The lucky bundle mounts the default-exported `TtsService` as the `lucky-tts` row, providing `ctx.tts` on the Cordis tree. The service rebuilds engines and subscribes to config and provider-store changes from its constructor via `ctx.effect`. Engines themselves come from TTS provider plugins: `@lucky/tts-default` (the `lucky-tts-default` row) declares `inject = ['tts']` and calls `ctx.effect(() => ctx.tts.register(...))` / `ctx.effect(() => ctx.tts.registerVoices(...))`; another plugin registers its own channel the same way.

| Location | Role |
|---|---|
| `~/.lucky/config.json` → `defaults.tts.engines` | engine id → `{ provider, displayName?, url?, options? }` JSON descriptor; `provider` names the registered plugin channel and `options` is provider-owned JSON. Explicit rows override discovered engines with the same id |
| `~/.lucky/config.json` → `defaults.tts.primary` | active engine id used by a persona that names none |
| `~/.lucky/config.json` → `defaults.tts.engineVoices` | engine id → voice it speaks with when a persona names none |
| `~/.lucky/config.json` → `defaults.tts.voices` | provider id → user voices; absent/empty falls back to the plugin-registered built-in table |
| `~/.lucky/config.json` → `defaults.tts.enginePresets` | engine id → request-body template (default HTTP channel; `{{text}}` / `{{voice}}` / `{{speed}}` / `{{volume}}` / `{{pitch}}` / `{{model}}` placeholders) |
| `~/.lucky/config.json` → `defaults.tts.engineStreams` | engine id → delivery mode (`pcm` or `transcode`) plus `rate` / `channels` |
| `~/.lucky/characters/<id>/persona.json` → `ttsEngine`, `ttsVoice` | a character's own engine and voice; an unregistered engine falls back to `defaults.tts.primary` |
| Provider store, TTS model rows (`input` includes `tts` and `url`) | discovered automatically by the default HTTP provider as `"<providerId>/<modelId>"` engines |

### What @lucky/tts gives you

- **Contracts.** `TTSEngine` (`id`, `displayName`, optional `url` / `pcm`, `synthesize(data, signal) → Promise<ReadableStream<Uint8Array>>`), `TTSRequest`, `TTSEngineSpec`, `TTSContext` and `TTSProvider`.
- **Plugin registration.** `ctx.tts.register(provider)` registers a channel with `discover(context)` (implicit engine descriptors) and `createEngine(spec, context)`; duplicate ids fail, and the returned disposer rebuilds the registry. `ctx.tts.registerVoices(providerId, voices)` registers a built-in voice table (duplicate tables fail). Plugins inject the `tts` service and keep these calls inside `ctx.effect`.
- **Registry.** `ctx.tts.listEngines()` returns `{ id, displayName, providerId, modelId, url, voice?, preset?, stream?, rate?, channels? }`; `getEngine(id)`; `rebuild()`; `synthesize(engineId, data, signal)` logs and rethrows engine failures and throws `Unknown TTS engine: <id>` for an unknown id.
- **Voice seam.** `@lucky/tts/voice.js` exports `prepareSpokenText(text)` (strips markdown/think blocks); `ctx.tts.synthesizeVoice(text, sessionId, speed?)` resolves engine + voice, synthesizes and returns a `Buffer` or `undefined` (never throws); `ctx.tts.engineForPersona(persona)` picks the card's registered engine or `defaults.tts.primary`.
- **Voice registry.** `ctx.tts.customVoices(providerId)`, `voicesFor(providerId)`, `voicesAll()`, `engineVoice(engineId)` and `voiceFor(engineId, personaVoice?)` implement the precedence persona → engine → provider default; `providerFromEngine(engineId)` is the pure id mapping.
- **Streaming and decoders** (`@lucky/tts/pcm.js`, `@lucky/tts/decoders.js`). `engineStream(engineId)` resolves the configured PCM format; `pcmContentType`/`pcmStream` declare and deliver `audio/pcm` (pass-through for `pcm`, transcode via the selected decoder otherwise). `selectedDecoder`, `decoderStatus`, `decodeToPcm`, `installFfmpeg`, `ffmpegInstalling` manage the bundled wasm MP3 decoder and the pinned ffmpeg install; `ffmpegBinary()` is the tree's single ffmpeg resolver.
- **RPC surface** (`api/rpc/media.ts`, namespace `tts`). Voice CRUD, engine CRUD over provider models, decoder selection/install, and `tts.synthesize` (resolves persona voice/engine, drains the provider stream into `{ base64, contentType }`).

### Observable success and failures

`rebuild()` collects provider-discovered descriptors first, overlays explicit `defaults.tts.engines` rows, and resolves each through its registered `provider`. A descriptor naming an unregistered provider or failing engine construction logs an error/warning and is skipped; synthesizing it then throws `Unknown TTS engine`. A missing provider key throws `TTS <providerId>: provider apiKey 未配置 (请在 Providers 设置中配置该提供商的 API Key)`. Non-2xx HTTP responses, decoder failures and synthesis failures are logged and rethrown to the caller.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`TtsService extends Service` from `@deepseek-ai/cordis` and registers itself as `tts`; its provider, voice and engine maps are instance state, scoped to the host tree's lifetime. The service declares `Context.tts` (and augments `AgentContext.tts` for the backend routes) through module augmentation. `rebuild()` derives a fresh engine map from the live provider store and `defaults.tts` config and swaps it in whole rather than patching entries.

Provider implementations are deliberately outside the core: `@lucky/tts-default` owns the Edge engine (`node-edge-tts`), the generic HTTP engine (Bearer POST, `{{name}}` preset templating sent verbatim through the shared `@lucky/util-core/template.js` engine, declarative `response` decoding), and the built-in `edge` voice table. This package keeps what every provider shares: registry/lifecycle, routing, voice precedence, persona resolution, PCM delivery and decoding.

Streaming is a contract, not a request option: every engine returns a `ReadableStream`. Streaming *to the ear* (PCM/transcode) is a separate operator choice per engine via `defaults.tts.engineStreams`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Provider/engine contracts, `TtsService` Cordis service (`ctx.tts`), voice/engine resolution and synthesis |
| [`src/voice.ts`](src/voice.ts) | `prepareSpokenText` |
| [`src/voices.ts`](src/voices.ts) | `Voice` type and `providerFromEngine` |
| [`src/pcm.ts`](src/pcm.ts) | `engineStream`, `pcmContentType`, `pcmStream` |
| [`src/template.ts`](src/template.ts) | Re-exports the shared template engine's typed JSON substitution for preset consumers |
| [`src/decoders.ts`](src/decoders.ts) | wasm MP3 decoder, ffmpeg resolution/pipe, pinned checksum-verified install |
| `@lucky/tts-default` (`packages/tts/tts-default`) | Edge and generic HTTP provider channels and default voice tables |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Default TTS plugin](../tts-default/README.md) — Edge/HTTP channels and JSON request/response options.
- [TTS domain](../README.md)
- [`api/server/src/rpc/media.ts`](../../api/server/src/rpc/media.ts) — `tts.*` RPC methods.
- [`providers/index.ts`](../../providers/providers/src/index.ts) — merged provider view and keys.
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts) — `defaults.tts` schema and persona fields.
- [`client/runtime/src/apis/tts.ts`](../../client/runtime/src/apis/tts.ts) — client synthesis/API types.
- [`gateway/src/media.ts`](../../gateway/gateway/src/media.ts) — shared ffmpeg resolver consumer.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No plugin, no engine** — without a registered provider channel the registry is empty; disabling the default plugin removes `edge` and HTTP provider engines until another plugin supplies channels.
- **Engine CRUD is provider-model based** — `tts.createEngine` / `deleteEngine` / `updateEngine` edit provider TTS model rows; explicit JSON engines in `defaults.tts.engines` are edited through config.
- **A card outlives the engine it names** — an unregistered `ttsEngine` silently falls back to `defaults.tts.primary`; an invalid voice id fails at synthesis.
- **Content type fallback** — without a PCM/transcode mode, `tts.synthesize` labels audio `audio/mpeg` regardless of provider response type.
- **No retry, caching or per-engine concurrency cap** — synthesis failures return to the caller; the process-wide admission slot is the only cap.
- **JSON envelopes buffer once** — only `audio/*` responses stream end to end.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

- A voice bug starts with the merged provider view, the engine descriptor, and whether the provider plugin registered its channel; `rebuild()` logs unknown providers/channels.
- Vendor-specific request/response shaping belongs in a TTS provider plugin (the default HTTP plugin's `options` and presets), not in `TTSRequest` or this seam.
- The service is mounted by the host tree's `lucky-tts` row, not by the HTTP server; routes and the gateway read `ctx.tts` (or `(await getAgentContext()).tts`) and fail while the host tree is unavailable.
- Resolve "which voice" only through `ctx.tts.voiceFor` / `ctx.tts.synthesizeVoice`; do not add a third answer.

</details>
