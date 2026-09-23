---
description: "The text-to-speech engine registry behind lucky's voice output, for users and maintainers configuring a voice provider or debugging why a synthesis returns silence."
kind: "package-reference"
---

# @lucky/tts

English | [中文](README.zh.md)

## Summary

Use this package to turn text into an audio stream through whichever TTS engine the user configured. It keeps one registry of engines — Microsoft Edge TTS plus one generic HTTP engine per TTS model declared on any effective provider — and rebuilds that registry from config, so adding a model row is what adds a voice. Every engine returns a `ReadableStream` of audio bytes rather than a buffered payload, because the route pipes it straight to the client. The package also owns the one resolution of *who speaks* — the session's persona card, which carries both halves of how that character sounds (its `voice`, and the `ttsEngine` it speaks through, falling back to `defaults.tts.primary`), with chat markdown stripped to a spoken script — which the gateway's auto-TTS answers voice messages through, so no caller invents a voice path of its own. The package synthesizes only: it ships no voice catalog, no playback, no speech-to-text, and no Live2D lip-sync — the client tree owns all of that.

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
| `~/.lucky/characters/<id>/persona.json` → `ttsEngine`, `voice` | One character's own engine and voice; `ttsEngine` naming an unregistered id falls back to `defaults.tts.primary`, `voice` is the id the engine receives |
| Provider store, model rows with `input` containing `tts` **and** a `url` | One `GenericHttpTTSEngine` each; the `url` is the generation endpoint |
| Provider store, the provider's `apiKey` | Read on every `synthesize`, so a rotated key takes effect on the next call |

### What @lucky/tts gives you

- **The engine contract.** `TTSEngine` — `id`, `displayName`, optional `url`, and `synthesize(data, signal) → Promise<ReadableStream<Uint8Array>>`. An engine that buffers its whole payload violates the contract, not just the perf guidance.
- **`TTSRequest`.** The request body: `text`, `voice`, optional `speed` / `volume` / `pitch`, plus an index signature that carries the client's preset extras (`voice_setting`, `audio_setting`, …) straight through to the provider — the generic engine spreads the whole object into the request body.
- **The registry.** `ttsService.listEngines()` returns `{id, displayName, providerId, modelId, url}` rows (the ids split on the first `/`, so `edge` reports itself as its own provider and model); `getEngine(id)`; `register(engine)`; `rebuild()`.
- **Synthesis.** `ttsService.synthesize(engineId, data, signal)` forwards to the engine, logs and rethrows an engine failure, and throws `Unknown TTS engine: <id>` for an id the registry does not hold.
- **The generic HTTP engine.** `GenericHttpTTSEngine` builds `{...data, model: modelId}`, POSTs it with a Bearer key, and normalizes the response: an `audio/*` content type passes `res.body` straight through, a JSON envelope is buffered once and its hex audio field decoded, and anything else is re-emitted as a single-chunk stream.
- **`initTTS()`.** Rebuild + `onConfigChange(() => ttsService.rebuild())`.
- **The voice seam** (`@lucky/tts/voice.js`). `prepareSpokenText(text)` reduces a reply to a spoken script (think blocks and fenced code dropped, emphasis markers stripped); `synthesizeVoice(text, sessionId, speed?)` resolves the engine and the voice, synthesizes through the registry, and returns the audio as a `Buffer` — or `undefined`, never a throw, when no engine is configured, the persona carries no voice, the text says nothing once spoken, or the synthesis fails. The optional `speed` is the per-call rate override, clamped to hermes' 0.25-4.0 band before it reaches the engine. Its one caller is the gateway's auto-TTS leg, which the `/voice` modes decide when to run — the console's own playback resolves its engine the same way but streams through the registry directly, because the client names the voice and the vendor body.
- **Which engine a character speaks through.** `engineForPersona(persona)` is the one answer: the card's `ttsEngine` while that id is still registered in the registry, else `defaults.tts.primary` — a card naming an engine somebody deleted sounds on the global engine rather than going silent. `synthesizeVoice` reads it and the card's `voice` off the same `getSessionPersona(sessionId)` call, so one character is one voice on one engine wherever it speaks. The card itself is written by the persona package and the console's persona editor — this package only reads it.

### Observable success and failures

`rebuild()` clears the registry and registers `edge` first, then one engine per TTS-capable model of every effective provider — so a provider whose models carry no `url` contributes nothing, and a provider added later contributes after the next rebuild (a config change, or an explicit `ttsService.rebuild()` from the engines route). `listEngines()` order is registration order: `edge`, then provider iteration order.

Synthesis failures are loud and specific. A missing or placeholder key (`your-api-key`) throws `TTS <providerId>: provider apiKey 未配置 (请在 ~/.lucky/config.json 里设置)` before any request is sent. A non-2xx response throws `TTS <providerId> <modelId> <status>: <body>`. An `audio/*` response with no body throws `empty response body`. A JSON envelope whose audio field is not a hex string falls back to emitting the raw body bytes rather than failing.

Cancellation is honoured end to end: the route passes no signal today, but every path accepts one — a fetch-based engine aborts its request, and the Node `Readable` wrapper destroys the source stream on abort and on consumer cancel, so a disconnected client does not leave a synthesis running.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains why the registry looks the way it does; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

The registry is a `Map<string, TTSEngine>` rebuilt wholesale from config rather than patched. That is the deliberate simplification: engine rows are derived state, so `rebuild()` deleting everything and re-registering is cheaper to reason about than incremental updates, and it makes config the only source of truth.

The second decision is that the backend does not own the provider request shape. The generic engine sends the request body it was handed, with `model` injected from the model id, because the client's per-provider presets (`voice_setting`, `audio_setting`, …) are the source of truth for what each vendor expects — the schema's index signature exists to carry them through unexamined.

Streaming is a contract, not a preference. `synthesize` returns a `ReadableStream` so the route can hand it to `new Response(stream)` and let the first bytes reach the client before synthesis finishes; the Node-to-Web adapter exists only for Edge TTS, whose library hands back a Node `Readable`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The engine contract, the Edge engine, the generic HTTP engine, the response normalizers, the registry service and `initTTS` |
| [`src/voice.ts`](src/voice.ts) | The voice seam: `prepareSpokenText`, `synthesizeVoice`, and `engineForPersona` — the one engine + voice resolution the gateway's voice replies and the TTS route both call |

### The two engines

`EdgeTTSEngine` dynamically imports `msedge-tts` (a dependency, not an HTTP call of our own), pins the output format to 24 kHz 48 kbit mono MP3, converts `speed` into the library's percentage rate, and wraps the returned Node stream. It takes no credentials — the library drives the public Edge read-aloud endpoint.

`GenericHttpTTSEngine` is one class for every HTTP provider and holds only identity (`id`, `providerId`, `modelId`, `url`). The key is *not* held on the instance: it is read from the effective provider store inside `synthesize`, which is what makes a rotated key take effect without a rebuild — while the `url` is captured at construction, so a URL change needs one. Response normalization walks three envelope shapes (`data.data.audio`, `data.audio`, `audio`) for a hex payload, which covers the vendor shapes seen so far; a shape it does not recognize degrades to raw bytes instead of an error.

### The registry

`rebuild()` keys engines by `"<providerId>/<modelId>"` and picks models whose `input` includes `tts` and which declare a `url`. `listEngines()` derives `providerId` / `modelId` back out of the id by splitting on the first `/`, and `edge` — which has no slash — reports itself as both. `synthesize` resolves the engine, forwards, and on failure logs `TTS <id> failed: <message>` before rethrowing, so the process log keeps the reason the route returns to the client.

`initTTS()` is the mount: rebuild, then subscribe to config changes. It is called once from the serve path, so a `dsh` command-head run never builds a registry it cannot serve.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [TTS domain](../README.md) — how this package sits beside the providers, usage and Live2D domains.
- [`api/routes/capability/tts.ts`](../../api/server/src/routes/capability/tts.ts) — `GET/POST /api/v1/tts/engines`, `PUT/DELETE /api/v1/tts/engines/:providerId/:modelId`, and `POST /api/v1/tts` (the streaming synthesis).
- [`providers/index.ts`](../../providers/providers/src/index.ts) — the merged provider view the registry iterates and the key it reads per call.
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts) — the `Model` row (`input`, `url`) and the `defaults.tts.primary` config field.
- [`packages/client/runtime/src/apis/tts.ts`](../../client/runtime/src/apis/tts.ts) — the client that posts text and plays the returned stream.
- [`plugins/lucky-gateway/src/media.ts`](../../../plugins/lucky-gateway/src/media.ts) — where a reply is scanned for media references before delivery.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. Synthesis is driven by the client and by the gateway, and no tool exposes the registry to a model.

#### KV Cache effect

None — nothing here reaches a request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the registry is a poor fit or needs operational care. They are current package constraints, not a task backlog.

- **The engine list is exactly the provider store's TTS rows** — there is no independent voice catalog and no way to register a one-off voice, so a provider that is not in the store cannot be spoken through.
- **A card outlives the engine it names** — deleting an engine leaves its id on every card that chose it, and the next synthesis falls back to `defaults.tts.primary` silently; the console's persona editor keeps showing the stale id until someone changes it. Nothing validates a voice either, so a voice id the engine rejects fails the synthesis, which surfaces as "no audio" rather than as a bad voice.
- **The `url` is captured at construction** — changing a model's endpoint in place requires a rebuild; only the key is re-read per call.
- **The generic engine's output is always MP3-framed by the route** — the response sets `Content-Type: audio/mpeg` regardless of what the provider returned, so a provider serving another audio format is labelled wrongly.
- **Edge TTS is unpinned** — it follows the library's current public endpoint and formats, with no fallback when that endpoint changes.
- **No retry, no caching, no concurrency cap of its own** — a failed synthesis is reported to the client; retries are the client's decision, and the route's slot cap is the process-wide one.
- **A JSON envelope costs one full buffer** — hex-envelope providers are read into memory once before being re-emitted as a single chunk; only `audio/*` responses stream end to end.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code.

- The registry is config-derived, so the cheapest way to reason about a voice bug is to read the merged provider view first: whether the model row has `input` containing `tts` and a `url`, and whether the provider key resolves.
- The client's preset extras ride through the request body untouched by design; a new vendor quirk belongs in the client's preset, not in a per-vendor branch here.
- `initTTS` lives in the serve path rather than in a bootstrap phase, because a registry with no listener is useful to nobody — keep it out of the dsh command head.
- The voice seam exists so a producer of speech calls one function instead of the registry directly: `synthesizeVoice` is what the gateway's voice replies use, and a second producer should join that path rather than re-resolve the engine and the voice for itself.

</details>
