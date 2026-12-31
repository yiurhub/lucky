---
description: "Lucky's builtin TTS provider plugin — registers the Edge and generic HTTP channels and the default voice tables on the @lucky/tts provider seam."
kind: "package-reference"
---

# @lucky/tts-default

English | [中文](README.zh.md)

## Summary

This is the builtin TTS provider plugin (in `packages/tts/tts-default`). `@lucky/tts` is only the provider seam: it resolves engines from plugin discovery and JSON descriptors, owns voice/persona resolution and PCM delivery, and ships no concrete engine. This plugin supplies the default implementations: the credential-free Edge channel (`edge`), the generic HTTP channel (`http`) for provider TTS model rows and explicit descriptors, and the built-in `edge` voice table. It declares `inject = ['tts']` and registers them on the host's `ctx.tts` service inside `ctx.effect`, so unload and HMR retract them cleanly. Removing this plugin leaves the seam without those channels until another TTS plugin registers one.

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

The lucky bundle mounts `@lucky/tts` as the `lucky-tts` service row (`ctx.tts`) and this plugin as the `lucky-tts-default` row. Its registrations are effect-owned, so dsh HMR unregisters and re-registers them cleanly.

### Channels

- **`edge`** — `EdgeTTSEngine` uses `node-edge-tts` with its public read-aloud endpoint (no API key), fixes output to 24 kHz 48 kbit mono MP3, derives `lang` from the voice id and converts `speed` to an SSML relative rate. A descriptor `{ "provider": "edge" }` under `defaults.tts.engines.<id>` creates one engine per id; the default config ships `edge`.
- **`http`** — `GenericHttpTTSEngine` POSTs JSON with `Authorization: Bearer <provider apiKey>`. `discover(context)` contributes one engine per provider model whose `input` includes `tts` and has a `url` (id `"<providerId>/<modelId>"`); explicit descriptors `{ "provider": "http", "url": "...", "options": {...} }` route additional engines, resolving their key from the effective provider named by the engine id's `<providerId>/` prefix. The API key is read from the provider store on every synthesis, so key rotation needs no rebuild.

### JSON options (`defaults.tts.engines[id].options`)

| Option | Meaning |
|---|---|
| `preset` | Request-body template (JSON object or array); overrides `defaults.tts.enginePresets[id]`. The rendered template is the exact JSON request body — no flat-field merge and no forced `model`. Placeholders use `{{name}}`: `text`, `voice`, `model` and, when supplied, `speed` / `volume` / `pitch`; rendering runs on the shared `@lucky/util-core/template.js` engine. A whole-string placeholder keeps its JSON type; embedded placeholders stringify; `\{{`, `\}}` and `\\` escape literals; missing variables and malformed placeholders throw. |
| `response` | How the HTTP response is read (default `{ "type": "audio" }`): stream the body bytes through untouched. `{ "type": "json", "path": "data.audio", "encoding": "base64" \| "hex" }` buffers JSON, reads the string at the dot path and decodes it. There is no content-type or envelope guessing. |

### Voice tables

`ctx.tts.registerVoices` registers the built-in `edge` voices (Xiaoxiao / Yunxi / Yunjian / Xiaoyi). User voices in `defaults.tts.voices` shadow the built-in table for that provider; clearing them restores it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the two providers plug into the seam; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **The seam owns resolution; the plugin owns engines.** `@lucky/tts` calls `discover` and `createEngine` on registered providers and routes requests; this plugin only returns engine objects that answer one text-plus-options request with an audio stream.
- **Templates are data, not code.** An HTTP engine renders its JSON body through the shared `@lucky/util-core/template.js` engine (`substituteTemplate`); `preset` overrides the config's `enginePresets[id]`, and an engine without a template falls back to a flat JSON body of the request variables.
- **Keys are read per synthesis.** The HTTP engine looks up the effective provider on every call, so a rotated key applies to the next utterance without a rebuild.
- **Registrations are effect-owned.** `apply(ctx)` wraps both provider registrations and every voice table in `ctx.effect`, so disposal retracts them.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry (`apply`, `name`, `inject`) and exports |
| [`src/edge.ts`](src/edge.ts) | Edge engine and provider channel |
| [`src/http.ts`](src/http.ts) | Generic HTTP engine, preset template rendering, declarative response decoding (tests in `tests/tts-default.spec.ts`) |
| [`src/voices.ts`](src/voices.ts) | Built-in voice tables |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/tts`](../../tts/tts/README.md) — the `tts` Cordis service, provider/voice registration API, voice resolution, PCM delivery and decoders.
- [`@lucky/providers`](../../providers/providers/README.md) — the provider store `discover` and the HTTP engine read keys and model URLs from.
- [`@lucky/util-core`](../../util/core/README.md) — the shared template engine behind `preset` rendering.
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) — the `lucky-tts` and `lucky-tts-default` rows.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no prompt section, tool definition, or other model-visible text.

#### KV Cache effect

None; the package never alters a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Edge output is fixed** — the Edge engine always requests `audio-24khz-48kbitrate-mono-mp3`, derives `lang` from the first two voice-id segments and maps `speed` to a relative SSML rate; a 60 s timeout caps one request.
- **HTTP engines need a provider key and a URL** — a missing or placeholder `your-api-key` key throws on synthesis, and an explicit descriptor without `url` (and no matching provider model URL) throws when the engine is created.
- **HTTP responses are not sniffed** — the default response mode streams the body bytes as audio; JSON responses must name the dot path and `base64` / `hex` encoding, and unknown option keys are rejected when the engine is created.
- **Discovery covers TTS-capable model rows only** — `discover` adds a model whose `input` includes `tts` and that has a `url`; anything else needs an explicit descriptor.
- **User voices shadow the built-in table** — `defaults.tts.voices` entries replace the built-in `edge` voices for that provider; clearing them restores the built-in table.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Provider ids `edge` and `http` are what `defaults.tts.engines` rows name; renaming one orphans existing config. `inject = ['tts']` guarantees the seam exists before `apply`, and every registration stays inside `ctx.effect` so HMR disposes it. The HTTP engine reads its key through `getEffectiveProvider` on each synthesis by design: caching the key here would break key rotation and add a second store beside `@lucky/providers`.

</details>
