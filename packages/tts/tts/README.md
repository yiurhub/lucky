---
description: "The text-to-speech engine registry behind lucky's voice output, for users and maintainers configuring a voice provider or debugging why a synthesis returns silence."
kind: "package-reference"
---

# @lucky/tts

English | [中文](README.zh.md)

## Summary

Use this package to turn text into an audio stream through whichever TTS engine the user configured. It keeps one registry of engines — Microsoft Edge TTS plus one generic HTTP engine per TTS model declared on any effective provider — and rebuilds that registry from config, so adding a model row is what adds an engine. Every engine returns a `ReadableStream` of audio bytes rather than a buffered payload; `tts.synthesize` drains it into a base64 RPC result and the client wraps the decoded bytes into its own stream. The package also owns voices and the one resolution of *who speaks*: the voices a provider offers (its built-in table while the user has added none of their own, the user's own list afterwards), the voice each engine speaks with, and the voice a turn is synthesized with — the session's persona card naming it, else the engine's own, else the provider's first built-in — with chat markdown stripped to a spoken script. That one resolution is what the gateway's auto-TTS answers voice messages through, and what `tts.synthesize` serves the client's own playback with, so no caller invents a voice path of its own. The package synthesizes only: no playback, no speech-to-text, and no Live2D lip-sync — the client tree owns all of that.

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

`ttsService` is the whole surface a caller touches: `listEngines()` for the settings UI, `synthesize(engineId, data, signal)` for audio. The engine id is always either `edge` or the full `"<providerId>/<modelId>"`, which is also the literal stored in `config.json`'s `defaults.tts.primary` — so which engine speaks is a config value (the global one, or the character's own card), never a request field.

### When to choose it

Choose it when a surface needs audio bytes for text through the user's own provider credentials. Do not choose it for voice discovery (the engines it lists are exactly the TTS models the provider store knows), for playback or mouth movement (client-side), or for speech-to-text (the desktop shell owns its STT models under `~/.lucky/voice-models/`). The built-in `edge` engine needs no credentials at all, which makes it the working default when nothing else is configured.

### Mount and configure

Import the module and call `initTTS()` once from the serve path — it rebuilds the registry and subscribes to config changes, so a `config.json` edit re-registers engines without a restart. There is no plugin to mount and no package-level config; the inputs are:

| Location | Role |
|---|---|
| `~/.lucky/config.json` → `defaults.tts.primary` | The active engine id (`edge`, or `"<providerId>/<modelId>"`) — what a character with no engine of its own speaks through |
| `~/.lucky/config.json` → `defaults.tts.engineVoices` | engine id → the voice that engine speaks with, for a persona card that names none; written and read through the engine RPC methods |
| `~/.lucky/config.json` → `defaults.tts.voices` | provider id → the voices the user added there; absent or empty means the provider still offers the built-in table |
| `~/.lucky/config.json` → `defaults.tts.enginePresets` | engine id → the request body template that engine posts, with `:text` / `:voice` / `:speed` / `:volume` / `:pitch` substituted at synthesis time; absent or empty means the flat `{ text, voice, … }` body goes out; written and read through the engine RPC methods |
| `~/.lucky/characters/<id>/persona.json` → `ttsEngine`, `ttsVoice` | One character's own engine and voice; `ttsEngine` naming an unregistered id falls back to `defaults.tts.primary`; `ttsVoice` is the id that person speaks with, while the engine's own voice answers for a card that names none. The card's `voice` field is the `## Voice` style block the model reads, never a voice id |
| Provider store, model rows with `input` containing `tts` **and** a `url` | One `GenericHttpTTSEngine` each; the `url` is the generation endpoint |
| Provider store, the provider's `apiKey` | Read on every `synthesize`, so a rotated key takes effect on the next call |

### What @lucky/tts gives you

- **The engine contract.** `TTSEngine` — `id`, `displayName`, optional `url`, and `synthesize(data, signal) → Promise<ReadableStream<Uint8Array>>`. An engine that buffers its whole payload violates the contract, not just the perf guidance.
- **`TTSRequest`.** The request body: `text`, `voice`, optional `speed` / `volume` / `pitch`. The generic engine spreads it into the provider's request body with `model` injected, so what a vendor needs is a change to this shape rather than a body a client builds.
- **The registry.** `ttsService.listEngines()` returns `{id, displayName, providerId, modelId, url, voice?, preset?}` rows (the ids split on the first `/`, so `edge` reports itself as its own provider and model; `voice` and `preset` are that engine's own, present only when it names them); `getEngine(id)`; `register(engine)`; `rebuild()`.
- **Synthesis.** `ttsService.synthesize(engineId, data, signal)` forwards to the engine, logs and rethrows an engine failure, and throws `Unknown TTS engine: <id>` for an id the registry does not hold.
- **The generic HTTP engine.** `GenericHttpTTSEngine` POSTs the request with a Bearer key and normalizes the response: an `audio/*` content type passes `res.body` straight through, a JSON envelope is buffered once and its hex audio field decoded, and anything else is re-emitted as a single-chunk stream. The body is the engine's preset with its `:text` / `:voice` / `:speed` / `:volume` / `:pitch` placeholders filled in — a whole-string placeholder keeps the value's own type, a substring one is stringified, an unknown name is left as written — and with the flat `text` / `voice` / `speed` / `volume` / `pitch` spread over it plus `model` injected from the model id. Without a preset the flat `{...data, model}` body is what goes out, which is what every provider that accepts one understands.
- **`initTTS()`.** Rebuild + `onConfigChange(() => ttsService.rebuild())`.
- **The voice seam** (`@lucky/tts/voice.js`). `prepareSpokenText(text)` reduces a reply to a spoken script (think blocks and fenced code dropped, emphasis markers stripped); `synthesizeVoice(text, sessionId, speed?)` resolves the engine and the voice, synthesizes through the registry, and returns the audio as a `Buffer` — or `undefined`, never a throw, when no engine is configured, no voice resolves, the text says nothing once spoken, or the synthesis fails. The optional `speed` is the per-call rate override, clamped to hermes' 0.25-4.0 band before it reaches the engine. Its caller is the gateway's auto-TTS leg, which the `/voice` modes decide when to run — the client's own playback calls `tts.synthesize`, which resolves the same way and drains the registry stream into its `{ base64, contentType }` result.
- **The voice registry** (`@lucky/tts/voices.js`). `VOICES_BY_ENGINE` is the built-in table, keyed by provider; `voicesFor(providerId)` answers with the user's own list while they have one and the built-ins otherwise, `customVoices(providerId)` with the user's list alone, and `engineVoice(engineId)` with the voice an engine's row names. `voiceFor(engineId, personaVoice?)` is the whole precedence in one call: the persona card's voice, else the engine's, else the provider's first built-in — empty only when nothing names one, which is the caller's cue to report rather than synthesize.
- **The streaming seam** (`@lucky/tts/pcm.js`). `engineStream(engineId)` reads `defaults.tts.engineStreams` — how that engine's audio is delivered: `pcm` when the provider already answers raw PCM, `transcode` when the server decodes a container (edge answers MP3) into PCM. It sits beside `engineVoices` and `enginePresets` for the same reason: `edge` has no model row to hang a delivery choice on. `pcmContentType(config)` is the header that format is declared in (`audio/pcm; rate=24000; channels=1`) and `pcmStream(source, config)` is the framing — a `pcm` engine passes through untouched, a `transcode` one goes through the decoder the config names, and a decoder this machine cannot run leaves the engine its own bytes instead of answering a format nothing will fill.
- **The decoder seam** (`@lucky/tts/decoders.js`). `selectedDecoder()` reads `defaults.tts.decoder` (absent → `wasm`); `decoderStatus()` reports every decoder with what this machine can run and why; `decodeToPcm(input, {rate, channels})` answers interleaved s16le at exactly that format — from the bundled mpg123 WASM decoder, or from ffmpeg, whose binary resolves `LUCKY_FFMPEG` → `~/.lucky/bin/ffmpeg.exe` → `ffmpeg-static` → `PATH`. `installFfmpeg()` downloads the pinned build, verifies its sha256 and lands it in `~/.lucky/bin/`, with `ffmpegInstalling()` as the progress flag. A decoder that cannot run throws before yielding anything, which is what lets the selecting RPC method refuse it with an error.
- **The methods that write all of it** (`api/rpc/media.ts`, namespace `tts`). `tts.listVoices` answers every provider's list at once and one provider's with `providerId`; `tts.addVoice` adds one to that list, `tts.updateVoice` edits its `name` / `description` in place, and `tts.deleteVoice` removes one — the built-ins are the fallback list, so an id the effective list already holds is refused as already present. `tts.listEngines` / `tts.createEngine` / `tts.updateEngine` / `tts.deleteEngine` carry each engine's voice beside its identity, and removing the last user voice of a provider restores its built-in list. `tts.getDecoders` / `tts.setDecoder` / `tts.installFfmpeg` manage the decoder choice. `tts.synthesize` resolves the engine/voice for the session's persona and returns the synthesized audio as `{ base64, contentType }`.
- **Which engine a character speaks through, and with which voice.** `engineForPersona(persona)` is the one engine answer: the card's `ttsEngine` while that id is still registered in the registry, else `defaults.tts.primary` — a card naming an engine somebody deleted sounds on the global engine rather than going silent. `voiceFor` is the one voice answer, and `synthesizeVoice` takes both off the same `getSessionPersona(sessionId)` call, so one character is one voice on one engine wherever it speaks. The card itself is written by the persona package and the console's persona editor — this package only reads it.

### Observable success and failures

`rebuild()` clears the registry and registers `edge` first, then one engine per TTS-capable model of every effective provider — so a provider whose models carry no `url` contributes nothing, and a provider added later contributes after the next rebuild (a config change, or an explicit `ttsService.rebuild()` from the engine RPC methods). `listEngines()` order is registration order: `edge`, then provider iteration order.

Synthesis failures are loud and specific. A missing or placeholder key (`your-api-key`) throws `TTS <providerId>: provider apiKey 未配置 (请在 ~/.lucky/config.json 里设置)` before any request is sent. A non-2xx response throws `TTS <providerId> <modelId> <status>: <body>`. An `audio/*` response with no body throws `empty response body`. A JSON envelope whose audio field is not a hex string falls back to emitting the raw body bytes rather than failing.

Engine calls accept an `AbortSignal`: a fetch-based engine aborts its request, and the edge async-iterator wrapper closes its iterator on abort and on consumer cancel. The `tts.synthesize` RPC handler drains the stream into `{ base64, contentType }` before answering and does not forward the request signal, so a disconnected client does not cut an in-flight synthesis short.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains why the registry looks the way it does; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

The registry is a `Map<string, TTSEngine>` rebuilt wholesale from config rather than patched. That is the deliberate simplification: engine rows are derived state, so `rebuild()` deleting everything and re-registering is cheaper to reason about than incremental updates, and it makes config the only source of truth.

The second decision is that voices are config, not provider data. A voice list belongs to a provider and an engine's own voice belongs to an engine id, but only HTTP engines have a model row to hang either on — `edge` has neither — so both live in `config.json` beside `defaults.tts.primary`, and the RPC handlers decorate the engine rows with them. The provider body is config for the same reason: vendors disagree about its shape, and the preset is the one place that disagreement is written down, per engine, instead of being hardcoded here or assembled by a client. An engine without one posts the flat `{...data, model}` body, so a provider that needs nothing special needs no preset.

Streaming is a contract, not a preference. `synthesize` returns a `ReadableStream` so callers can drain it as it arrives (the `tts.synthesize` RPC handler collects it into its base64 payload, the gateway's auto-TTS path buffers it); the async-iterator-to-Web adapter exists only for Edge TTS, whose `node-edge-tts` library hands back an async audio iterator.

Streaming *to the ear* is a second, separate decision, and it is the operator's rather than the provider's: an engine row may name a stream mode, and then the synthesize result answers PCM (`audio/pcm; rate=…; channels=…`) instead of the engine's container, decoding it on the way out. Which decoder is config (`defaults.tts.decoder`) for the same reason the request body is: a machine may have ffmpeg or not, the bundled WASM decoder always works, and the choosing RPC method refuses a decoder the machine cannot run — so a streaming engine can never promise a format nothing will fill.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The engine contract, the Edge engine, the generic HTTP engine, the preset substitution and the default body it fills, the response normalizers, the registry service and `initTTS` |
| [`src/voice.ts`](src/voice.ts) | The voice seam: `prepareSpokenText`, `synthesizeVoice`, and `engineForPersona` — the delivery the gateway's voice replies go through |
| [`src/voices.ts`](src/voices.ts) | The voice registry: the built-in table, the config reads behind `defaults.tts.voices` and `defaults.tts.engineVoices`, and `voiceFor` |
| [`src/pcm.ts`](src/pcm.ts) | The streaming seam: `engineStream`, `pcmContentType`, `pcmStream`, and the PCM format's own defaults |
| [`src/decoders.ts`](src/decoders.ts) | The decoders: the wasm MP3 decoder, the ffmpeg binary's resolution and pipe, and the pinned, checksum-verified install |

### The two engines

`EdgeTTSEngine` dynamically imports `node-edge-tts` (a dependency, not an HTTP call of our own), pins the output format to 24 kHz 48 kbit mono MP3, converts `speed` into the library's relative SSML rate, derives the voice's locale for `lang`, and bridges the library's async audio iterator to a `ReadableStream` through Node's built-in `Readable.from` / `Readable.toWeb` (abort/cancel teardown included). It takes no credentials — the library drives the public Edge read-aloud endpoint.

`GenericHttpTTSEngine` is one class for every HTTP provider and holds only identity (`id`, `providerId`, `modelId`, `url`). The key is *not* held on the instance: it is read from the effective provider store inside `synthesize`, which is what makes a rotated key take effect without a rebuild — while the `url` is captured at construction, so a URL change needs one. Response normalization walks three envelope shapes (`data.data.audio`, `data.audio`, `audio`) for a hex payload, which covers the vendor shapes seen so far; a shape it does not recognize degrades to raw bytes instead of an error.

### The registry

`rebuild()` keys engines by `"<providerId>/<modelId>"` and picks models whose `input` includes `tts` and which declare a `url`. `listEngines()` derives `providerId` / `modelId` back out of the id by splitting on the first `/`, and `edge` — which has no slash — reports itself as both. `synthesize` resolves the engine, forwards, and on failure logs `TTS <id> failed: <message>` before rethrowing, so the process log keeps the reason the RPC method returns to the client.

`initTTS()` is the mount: rebuild, then subscribe to config changes. It is called once from the serve path, so a `dsh` command-head run never builds a registry it cannot serve.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [TTS domain](../README.md) — how this package sits beside the providers, usage and Live2D domains.
- [`api/rpc/media.ts`](../../api/server/src/rpc/media.ts) — the `tts.*` RPC methods (`listEngines`, `createEngine`, `updateEngine`, `deleteEngine`, `listVoices`, `addVoice`, `updateVoice`, `deleteVoice`, `getDecoders`, `setDecoder`, `installFfmpeg`, `synthesize`).
- [`providers/index.ts`](../../providers/providers/src/index.ts) — the merged provider view the registry iterates and the key it reads per call.
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts) — the `Model` row (`input`, `url`), the `Persona` card's `ttsEngine` / `ttsVoice`, and the `defaults.tts` config fields (`primary`, `voices`, `engineVoices`, `enginePresets`).
- [`packages/client/runtime/src/apis/tts.ts`](../../client/runtime/src/apis/tts.ts) — the client that posts text and plays the returned stream.
- [`plugins/lucky-gateway/src/media.ts`](../../../plugins/lucky-gateway/src/media.ts) — where a reply is scanned for media references before delivery.

-----

<a id="model-experience"></a>
## Model Experience

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the registry is a poor fit or needs operational care. They are current package constraints, not a task backlog.

- **The engine list is exactly the provider store's TTS rows** — a provider that is not in the store cannot be spoken through, and a voice registered for a provider with no engine is not reachable until one is added.
- **A card outlives the engine it names** — deleting an engine leaves its id on every card that chose it, and the next synthesis falls back to `defaults.tts.primary` silently; the console's persona editor keeps showing the stale id until someone changes it. Nothing validates a voice either, so a voice id the engine rejects fails the synthesis, which surfaces as "no audio" rather than as a bad voice. A card that names no voice speaks with its engine's, and with the provider's first built-in when the engine names none either; a provider with no built-ins and no user list leaves nothing to speak with, which `tts.synthesize` fails with an error rather than silence.
- **A preset cannot rename what the flat body carries** — `text` / `voice` / `speed` / `volume` / `pitch` are spread over the template at the top level and `model` is injected from the model id, so a vendor whose field for the spoken text is named otherwise needs it nested, not renamed. A `:name` with no value goes out as written, so a typo surfaces as the provider's own error rather than as a lucky-side refusal.
- **The `url` is captured at construction** — changing a model's endpoint in place requires a rebuild; only the key is re-read per call.
- **The generic engine's output is always MP3-framed by the synthesize result** — when no PCM/transcode mode applies, `tts.synthesize` reports `contentType: audio/mpeg` regardless of what the provider returned, so a provider serving another audio format is labelled wrongly.
- **Edge TTS is unpinned** — it follows the library's current public endpoint and formats, with no fallback when that endpoint changes.
- **No retry, no caching, no concurrency cap of its own** — a failed synthesis is reported to the client; retries are the client's decision, and the request slot cap is the process-wide one.
- **A JSON envelope costs one full buffer** — hex-envelope providers are read into memory once before being re-emitted as a single chunk; only `audio/*` responses stream end to end.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code.

- The registry is config-derived, so the cheapest way to reason about a voice bug is to read the merged provider view first: whether the model row has `input` containing `tts` and a `url`, and whether the provider key resolves.
- The provider request body is `TTSRequest` plus the engine's preset, and the preset is where a vendor's own shape lives — reach for it before changing `TTSRequest` or the generic engine, because the client that used to assemble that body is gone and the config row is what replaced it.
- `initTTS` lives in the serve path rather than in a bootstrap phase, because a registry with no listener is useful to nobody — keep it out of the dsh command head.
- The voice seam exists so a producer of speech resolves once instead of re-deriving precedence: `synthesizeVoice` for a buffered reply, `voiceFor` for a caller that streams through the registry itself (the `tts.synthesize` handler does), never a third answer to "which voice".

</details>
