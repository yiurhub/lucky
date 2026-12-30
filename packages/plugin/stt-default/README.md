---
description: "Lucky's builtin STT provider plugin — registers the offline sherpa-onnx recognizer, its streaming/Whisper model catalog and downloads on the @lucky/stt seam."
kind: "package-reference"
---

# @lucky/stt-default

English | [中文](README.zh.md)

## Summary

This is the builtin STT provider plugin (in `packages/plugin/stt-default`). `@lucky/stt` is only the provider seam: plugin registry, config/model routing, session control and model-management dispatch, with no recognizer or model catalog. This plugin declares `inject = ['stt']` and registers the default provider on `ctx.stt` inside `ctx.effect`: the offline sherpa-onnx provider `sherpa-onnx` with two recognizer families — a streaming Zipformer transducer emitting live partials for zh+en, and Whisper tiny/base/small batch models covering 90+ languages. The desktop main process mounts the same service and plugin in its own small Cordis context (it has no dsh host). Removing this plugin leaves the service without its default recognizer until another STT plugin registers.

## Use this package

The backend bundle mounts `@lucky/stt` as the `lucky-stt` service row and this plugin as the `lucky-stt-default` row; `apps/desktop/src/stt.ts` mounts `SttService` and this plugin in a minimal Cordis `Context` in Electron main. Native sherpa-onnx loading is lazy and guarded by `supported()` (Windows/Linux x64), so no process loads the addon until it recognizes speech.

### Provider behavior

- **Models** — `STT_MODELS` in `src/catalog.ts`: `sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20` (default), and `sherpa-onnx-whisper-{tiny,base,small}`. Files cache under `~/.lucky/voice-models/<id>/`; download is resumable via `.part` + HTTP Range, pausable/cancellable, and retries a failed file once through `LUCKY_HF_MIRROR` (default `hf-mirror.com`; empty disables). Progress and state go through the caller's `VoiceSink` as `voice:status`; `downloadVoiceModel` rejects with a friendly network message instead of emitting an error status.
- **Dictation** — `startVoice(sink, { modelId? })` checks/loads the model and arms a session, emitting `voice:listening` and `voice:status`; `feedVoice(buf)` accepts 16 kHz mono 16-bit PCM (streaming decodes incrementally and emits partial `voice:transcript` at most every 100 ms; Whisper accumulates); `stopVoice(sink)` flushes and emits the final transcript.
- **One-shot** — `transcribePcm(pcm, { modelId?, sink? })` reuses the cached recognizer, ensures the model on disk (downloading if needed), and decodes one clip without touching the active dictation session. Used by the backend gateway through `@lucky/stt`.
- **Management** — `listModels()`, `removeModel(modelId)` (unknown ids throw `unknown voice model`; removing drops the cached recognizer), `pauseDownload`, `cancelDownload`.

Select a different model/provider for gateway transcription via `config.json` → `defaults.stt`; desktop dictation uses `voiceInput.modelId` (empty selects the provider default).

## Further Exploration

- `src/index.ts` — plugin entry and provider export
- `src/catalog.ts` — model specs and Hugging Face mirror helpers
- `src/sherpa.ts` — sherpa recognizers, model downloads and provider object (`tests/index.spec.ts`, `tests/voice-model-remove.spec.ts`)
- `@lucky/stt` — the `stt` Cordis service, provider registration API and routing
