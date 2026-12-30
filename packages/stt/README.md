---
description: "The speech recognition family map: the STT provider seam and the default offline sherpa-onnx provider plugin."
kind: "package-group"
---

# stt/ — speech recognition family

English | [中文](README.zh.md)

## Summary

The STT family turns 16 kHz mono PCM into text through the registered speech-recognition provider plugin. `@lucky/stt` is the Cordis service `ctx.stt`, lucky's unified provider layer: provider registry, config/model routing, active dictation session control and model-management dispatch; it ships no recognizer and no model catalog. The default implementation — offline sherpa-onnx with the streaming Zipformer and Whisper models under `~/.lucky/voice-models/` — lives in `@lucky/stt-default` under `packages/plugin/stt-default`, used by desktop dictation and backend gateway transcription alike. Other STT plugins declare `inject = ['stt']` and register on `ctx.stt` inside `ctx.effect`; the desktop main process mounts the same service and plugin in its own small Cordis context. It is recognition only: microphone capture and playback live elsewhere.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`stt/`](stt/README.md) | The STT Cordis service: `STTProvider` contract, provider registration, routing by `defaults.stt` / model id, dictation session fan-out and model/transcription calls | `stt` (`SttService`, package default export; mounted by the `lucky-stt` row) |
| [`@lucky/stt-default`](../../plugin/stt-default/README.md) | Builtin provider plugin: offline sherpa-onnx recognizers, model catalog, resumable downloads and Hugging Face mirror fallback | `lucky-stt-default` row (`inject: ['stt']`); also mounted by the desktop main process's Cordis context |

`@lucky/stt` registers the `stt` Cordis service; `@lucky/stt-default` is a Cordis provider plugin that injects it. Providers load their native addons lazily on first use, so a process that never recognizes speech never loads them.

-----

<a id="related-documentation"></a>
## Related documentation

- [STT package reference](stt/README.md) — sink contract, provider routing and public calls.
- [Default STT plugin](../../plugin/stt-default/README.md) — sherpa-onnx recognizers, model catalog and downloads.
- [`apps/desktop/src/stt.ts`](../../apps/desktop/src/stt.ts) — Electron IPC-to-sink adapter and direct default-provider registration.
- [`client/ui-settings-general/src/general/voice-model-row.tsx`](../../client/ui-settings-general/src/general/voice-model-row.tsx) — settings panel over `window.lucky.voice`.
- [`tts/`](../tts/README.md) — the other half of the voice surface.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The `stt` Cordis service exists so consumers (desktop dictation, gateway inbound voice) share one routing/config surface while recognizer implementations stay replaceable plugins. Keep recognizer/native/model specifics in provider plugins and the service generic; the default plugin owns the sherpa-onnx model catalog and download state machine.

</details>
