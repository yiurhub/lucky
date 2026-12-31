---
description: "Lucky's builtin STT provider plugin — registers the offline sherpa-onnx recognizer, its streaming/Whisper model catalog and downloads on the @lucky/stt seam."
kind: "package-reference"
---

# @lucky/stt-default

English | [中文](README.zh.md)

## Summary

This is the builtin STT provider plugin (in `packages/stt/stt-default`). `@lucky/stt` is only the provider seam: plugin registry, config/model routing, session control and model-management dispatch, with no recognizer or model catalog. This plugin declares `inject = ['stt']` and registers the default provider on `ctx.stt` inside `ctx.effect`: the offline sherpa-onnx provider `sherpa-onnx` with two recognizer families — a streaming Zipformer transducer emitting live partials for zh+en, and Whisper tiny/base/small batch models covering 90+ languages. The desktop main process mounts the same service and plugin in its own small Cordis context (it has no dsh host). Removing this plugin leaves the service without its default recognizer until another STT plugin registers.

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

The backend bundle mounts `@lucky/stt` as the `lucky-stt` service row and this plugin as the `lucky-stt-default` row; `apps/desktop/src/stt.ts` mounts `SttService` and this plugin in a minimal Cordis `Context` in Electron main. Native sherpa-onnx loading is lazy and guarded by `supported()` (Windows/Linux x64), so no process loads the addon until it recognizes speech.

### Provider behavior

- **Models** — `STT_MODELS` in `src/catalog.ts`: `sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20` (default), and `sherpa-onnx-whisper-{tiny,base,small}`. Files cache under `~/.lucky/voice-models/<id>/`; download is resumable via `.part` + HTTP Range, pausable/cancellable, and retries a failed file once through `LUCKY_HF_MIRROR` (default `hf-mirror.com`; empty disables). Progress and state go through the caller's `VoiceSink` as `voice:status`; `downloadVoiceModel` rejects with a friendly network message instead of emitting an error status.
- **Dictation** — `startVoice(sink, { modelId? })` checks/loads the model and arms a session, emitting `voice:listening` and `voice:status`; `feedVoice(buf)` accepts 16 kHz mono 16-bit PCM (streaming decodes incrementally and emits partial `voice:transcript` at most every 100 ms; Whisper accumulates); `stopVoice(sink)` flushes and emits the final transcript.
- **One-shot** — `transcribePcm(pcm, { modelId?, sink? })` reuses the cached recognizer, ensures the model on disk (downloading if needed), and decodes one clip without touching the active dictation session. Used by the backend gateway through `@lucky/stt`.
- **Management** — `listModels()`, `removeModel(modelId)` (unknown ids throw `unknown voice model`; removing drops the cached recognizer), `pauseDownload`, `cancelDownload`.

Select a different model/provider for gateway transcription via `config.json` → `defaults.stt`; desktop dictation uses `voiceInput.modelId` (empty selects the provider default).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how models and recognizers are managed; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **One catalog, direct files.** `src/catalog.ts` lists each model's raw files and their Hugging Face URLs (no archive extraction); `STT_MODELS` order makes the first entry the default.
- **The native addon loads only when needed.** `supported()` gates on Windows/Linux x64, and `sherpa-onnx-node` is imported lazily through a variable specifier only after that gate, so an unsupported platform or an idle process never loads the native library.
- **Downloads are resumable and mirrored.** Files stream into `~/.lucky/voice-models/<id>/` with `.part` files and HTTP Range resume; a failed file is retried once through the Hugging Face mirror host, and pause/cancel state is kept per model.
- **Recognizers are cached per model.** `recognizerCache` / `recognizerLoading` keep one loaded recognizer per model id; removing a model drops its cache entry.
- **Progress rides the caller's sink.** All status and transcript events go through the `VoiceSink` the caller passed, as `voice:status`, `voice:listening` and `voice:transcript` frames.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry and provider export |
| [`src/catalog.ts`](src/catalog.ts) | Model specs and Hugging Face mirror helpers |
| [`src/sherpa.ts`](src/sherpa.ts) | sherpa recognizers, model downloads and provider object (tests in `tests/index.spec.ts`, `tests/voice-model-remove.spec.ts`) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/stt`](../../stt/stt/README.md) — the `stt` Cordis service, provider registration API and routing.
- [`@lucky/home-paths`](../../util/home-paths/README.md) — how the `~/.lucky` directory that holds `voice-models/` is resolved.
- [`@lucky/util-core`](../../util/core/README.md) — the logger used by the provider.
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) — the `lucky-stt` and `lucky-stt-default` rows.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no prompt section, tool definition, or other model-visible text.

#### KV Cache effect

None; the package never alters a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The native addon only runs on Windows/Linux x64** — `supported()` rejects other platforms and `sherpa-onnx-node` is never imported there; the desktop gates dictation on that check.
- **Models download from Hugging Face** — files cache under `~/.lucky/voice-models/<id>/`; a failed file retries once through `LUCKY_HF_MIRROR` (default `hf-mirror.com`, empty disables the fallback), and an unreachable network fails the download with a friendly message.
- **PCM input is fixed** — `feedVoice` accepts 16 kHz mono 16-bit PCM; the streaming model emits partial transcripts at most every 100 ms, while Whisper decodes once on stop.
- **One default provider** — the plugin registers only `sherpa-onnx`; a different STT provider must come from another plugin.
- **Model selection lives in config** — gateway transcription reads `config.json` → `defaults.stt`, desktop dictation reads `voiceInput.modelId`; unknown model ids throw `unknown voice model`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Keep `sherpa-onnx-node` behind the lazy variable-specifier import and the `supported()` gate: a static import loads the native addon at module evaluation, which crashes an unsupported startup, and the addon ships no type declarations so a literal specifier makes the compiler demand them. `STT_MODELS` is the single catalog — its first entry is the default — and every download and recognizer path derives from it. The plugin registers one provider (`sherpa-onnx`) inside `ctx.effect`; the desktop's own Cordis context mounts the same service and plugin.

</details>
