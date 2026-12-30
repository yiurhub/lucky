---
description: "The speech synthesis family map: the TTS provider seam and the default Edge/HTTP provider plugin."
kind: "package-group"
---

# tts/ — speech synthesis family

English | [中文](README.zh.md)

## Summary

The TTS family turns text into an audio stream through the provider plugin the user configured. `@lucky/tts` is the Cordis service `ctx.tts`, lucky's unified provider layer: it resolves engines from registered plugin channels and JSON descriptors (`defaults.tts.engines`), owns voice/persona resolution and PCM delivery, and streams audio bytes. The built-in implementations — Microsoft Edge TTS, the generic HTTP engine with JSON-configurable request/response parsing, and the Edge voice table — live in the plugin `@lucky/tts-default` under `packages/plugin/tts-default`; other TTS plugins declare `inject = ['tts']` and register channels on `ctx.tts` inside `ctx.effect`. Playback, lip-sync and speech-to-text live outside this domain.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`tts/`](tts/README.md) | The TTS Cordis service: `TTSProvider`/`TTSEngine` contracts, provider/voice registration, engine routing, voice resolution (`voiceFor`/`synthesizeVoice`), PCM delivery and decoders | `tts` (`TtsService`, package default export; mounted by the `lucky-tts` row) |
| [`@lucky/tts-default`](../../plugin/tts-default/README.md) | Builtin provider plugin: `edge` and `http` channels plus the `edge` voice table, injected with `tts` and registered on `ctx.tts` from the `lucky-tts-default` bundle row | `lucky-tts-default` row (`inject: ['tts']`) |

`@lucky/tts` registers the `tts` Cordis service; `@lucky/tts-default` is a Cordis provider plugin that injects it. Both are mounted by `plugins/lucky-bundle/cordis.patch.yml`.

-----

<a id="related-documentation"></a>
## Related documentation

- [TTS package reference](tts/README.md) — provider contracts, routing and delivery.
- [Default TTS plugin](../../plugin/tts-default/README.md) — Edge/HTTP channels, JSON options and voice tables.
- [`providers/`](../providers/README.md) — where TTS model rows and keys come from.
- [`api/server/src/rpc/media.ts`](../api/server/src/rpc/media.ts) — `tts.*` RPC methods.
- [`settings/`](../settings/settings/src/schemas.ts) — `defaults.tts` schema and persona fields.
- [`client/runtime/src/apis/tts.ts`](../client/runtime/src/apis/tts.ts) — client synthesis API.
- [`plugin/agent-sdk`](../../plugin/agent-sdk/README.md) — Cordis host plugin authoring contract.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The domain separates the Cordis service from implementations: engine details (Edge library, HTTP request/response parsing, vendor voice lists) belong in provider plugins, while the `tts` service, routing, voice precedence, PCM delivery and decoding stay shared in `@lucky/tts`. A new TTS backend is a Cordis plugin injecting `tts` and calling `ctx.tts.register(...)` — no core branch.

</details>
