---
description: "Lucky's builtin TTS provider plugin — registers the Edge and generic HTTP channels and the default voice tables on the @lucky/tts provider seam."
kind: "package-reference"
---

# @lucky/tts-default

English | [中文](README.zh.md)

## Summary

This is the builtin TTS provider plugin (in `packages/tts/tts-default`). `@lucky/tts` is only the provider seam: it resolves engines from plugin discovery and JSON descriptors, owns voice/persona resolution and PCM delivery, and ships no concrete engine. This plugin supplies the default implementations: the credential-free Edge channel (`edge`), the generic HTTP channel (`http`) for provider TTS model rows and explicit descriptors, and the built-in `edge` voice table. It declares `inject = ['tts']` and registers them on the host's `ctx.tts` service inside `ctx.effect`, so unload and HMR retract them cleanly. Removing this plugin leaves the seam without those channels until another TTS plugin registers one.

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

`ctx.tts.registerVoices` registers the built-in `edge` voices (晓晓 / 云希 / 云健 / 晓伊). User voices in `defaults.tts.voices` shadow the built-in table for that provider; clearing them restores it.

## Further Exploration

- `src/index.ts` — plugin entry (`apply`, `name`, `inject`) and exports
- `src/edge.ts` — Edge engine and provider channel
- `src/http.ts` — generic HTTP engine, preset template rendering, declarative response decoding (`tests/tts-default.spec.ts`)
- `src/voices.ts` — built-in voice tables
- `@lucky/tts` — the `tts` Cordis service, provider/voice registration API, voice resolution, PCM delivery and decoders
