---
description: "The speech synthesis family map: the engine registry and the HTTP and Edge engines that turn text into an audio stream."
kind: "package-group"
---

# tts/ — speech synthesis family

English | [中文](README.zh.md)

## Summary

The TTS family turns text into an audio stream through the provider the user configured. It registers one engine per TTS-capable model in the merged provider view plus a credential-free Microsoft Edge engine, rebuilds that registry from config, and streams the bytes to whoever asked. It is synthesis only: voice playback, lip-sync and speech-to-text live in the desktop client, and the provider endpoints and keys come from the provider family.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`tts/`](tts/README.md) | The `TTSEngine` contract, the Edge and generic HTTP engines, and the registry that rebuilds engines from config and streams a synthesis | — (plain module: `ttsService`, `initTTS()`) |

No package in this family registers a Cordis service: it is a workspace module imported by name (`@lucky/tts/tts.js`). `initTTS()` is called from the serve path, not from a boot phase.

-----

<a id="related-documentation"></a>
## Related documentation

- [TTS package reference](tts/README.md) — the engine contract, the registry and the response normalization in full.
- [`providers/`](../providers/README.md) — where a TTS model row and its key come from.
- [`api/routes/capability/tts.ts`](../api/server/src/routes/capability/tts.ts) — `/api/v1/tts` and the engine CRUD over this registry.
- [`settings/`](../settings/settings/src/schemas.ts) — `defaults.tts.primary`, the active engine id.
- [`desktop/renderer/apis/tts.ts`](../../apps/desktop/renderer/apis/tts.ts) — the client that posts text and plays the stream.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The family holds one package because the registry is derived state: engines exist only as a projection of the provider store, and a second package would have to duplicate that projection or depend on this one anyway. The renderer's per-vendor request presets are the reason the backend forwards the body untouched — a vendor quirk belongs there.

</details>
