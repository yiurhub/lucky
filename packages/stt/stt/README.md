---
description: "The speech-to-text provider seam behind lucky's dictation and inbound voice messages: plugin registration, model selection and session routing."
kind: "package-reference"
---

# @lucky/stt

English | [中文](README.zh.md)

## Summary

`@lucky/stt` is the Cordis service `ctx.stt`, lucky's unified speech-to-text provider layer. It routes dictation (`startVoice` / `feedVoice` / `stopVoice`), model management (`listVoiceModels`, `downloadVoiceModel`, `removeVoiceModel`, pause/cancel) and one-shot transcription (`transcribePcm`) to the registered STT provider plugin selected by `defaults.stt` config in `config.json` or by the model id a caller names. It owns no recognizer and no model catalog; the default provider — offline sherpa-onnx with the streaming Zipformer and Whisper models — lives in the plugin `@lucky/stt-default`. The core is Node-only and Electron-free: the backend mounts the default-exported `SttService` and `@lucky/stt-default` as the `lucky-stt` / `lucky-stt-default` rows, while the desktop main process mounts a small Cordis context with the same service and plugin because it has no dsh host tree. The package recognizes speech only: it captures no audio, owns no microphone, has no voice-activity detection, and does not speak.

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

### The sink

Every run reports to a `VoiceSink`: one call per event, carrying the desktop renderer's IPC channel names verbatim.

```ts
type VoiceChannel = 'voice:status' | 'voice:listening' | 'voice:transcript' | 'voice:download-done'
type VoiceSink = (channel: VoiceChannel, payload?: unknown) => void
```

A throwing sink (a destroyed window) is swallowed by the provider: a consumer that has gone away cannot break a run. `VoiceStatus` is `{ phase, progress?, message?, modelId? }` with `StatusPhase` one of `'downloading' | 'paused' | 'loading' | 'ready' | 'error'`; the other channels carry their obvious payloads (boolean listening, `{ text, isFinal }`, `{ modelId }`).

### Provider registration

A provider plugin implements `STTProvider`, declares `inject = ['stt']`, and registers through `ctx.effect(() => ctx.stt.register(provider))`. The contract carries:

- `id`, optional `displayName`
- `modelIds()` — served ids in picker order, first is the provider default
- `listModels()` → rows `{ id, label, displayLabel, sizeBytes, downloaded, default? }`
- optional `downloadModel(sink, modelId)`, `removeModel(modelId)`, `pauseDownload(modelId)` (sync boolean), `cancelDownload(modelId)` (async boolean), `supported()`
- `start(sink, { modelId? })`, `feed(buf)`, `stop(sink)`, `transcribe(pcm, { modelId?, sink? })`

### Routing and configuration

| Location | Role |
|---|---|
| `~/.lucky/config.json` → `defaults.stt.provider` | provider plugin id used when no caller names one; an unregistered id fails loud |
| `~/.lucky/config.json` → `defaults.stt.modelId` | model id used when no caller names one |
| caller `modelId` | routes to whichever registered provider's `modelIds()` includes it; if none does, the selected/default provider handles it |
| none of the above | the first registered provider and its default model |

Desktop dictation passes the model id from the desktop shell's settings (`voiceInput.modelId`, empty = provider default). The gateway's `transcribePcm` call uses `defaults.stt` or the registered default.

### Service calls (`ctx.stt`)

- **`startVoice(sink, opts)`** — begins a dictation; tears down any prior session or in-flight start first. `feedVoice(buf)` forwards one 16 kHz mono 16-bit PCM buffer to the active provider's session. `stopVoice(sink)` ends it and emits the final transcript. Only one dictation session is active at a time.
- **`transcribePcm(pcm, opts?)`** — one whole 16 kHz mono s16le clip in memory, trimmed text out; does not touch the active dictation session.
- **`listVoiceModels()`** — aggregates every registered provider's rows; a failing provider logs and contributes nothing.
- **`downloadVoiceModel(sink, modelId)` / `removeVoiceModel(modelId)`** — route to the provider serving the model; unknown models reach the default provider, whose contract decides (the default plugin rejects removal of an unknown id).
- **`pauseVoiceDownload(modelId)` / `cancelVoiceDownload(modelId)`** — route to the owning provider; `false` when nothing is downloading or the provider has no download support.
- **`supported()`** — whether the selected provider can run on this machine.

### Observable success and failures

Missing provider plugins make calls fail with `No STT provider is registered` or `STT provider "<id>" is not registered`; provider-level download, decode and platform errors propagate through the same calls. Every status/transcript/download event travels through the caller's sink.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`SttService extends Service` from `@deepseek-ai/cordis` and registers itself as `stt`; provider registrations, the active session and the start sequence counter are instance state scoped to the owning Cordis tree. The service augments `Context.stt` and `AgentContext.stt`. A duplicate provider id fails, and each registration disposer removes only that exact provider and clears a session it owned.

Each process owns its own Cordis service instance: the backend's lucky bundle mounts `lucky-stt` (`@lucky/stt`) plus `lucky-stt-default` (`@lucky/stt-default`), while `apps/desktop/src/stt.ts` creates a minimal Cordis `Context`, mounts `SttService`, then mounts the same default provider plugin. All recognizers, model caching and downloads live in that plugin.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Sink/provider contracts, `SttService` Cordis service (`ctx.stt`), routing and session control |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Default STT plugin](../../plugin/stt-default/README.md) — sherpa-onnx recognizers, model catalog, downloads and mirror rules.
- [STT domain](../README.md)
- [`apps/desktop/src/stt.ts`](../../../apps/desktop/src/stt.ts) — Electron IPC-to-sink adapter and direct default-provider registration.
- [`client/ui-settings-general/src/general/voice-model-row.tsx`](../../client/ui-settings-general/src/general/voice-model-row.tsx) — settings panel listing/downloading models over `window.lucky.voice`.
- [`gateway/src/transcribe.ts`](../../gateway/gateway/src/transcribe.ts) — inbound voice transcribe through this seam.
- [`tts/`](../../tts/tts/README.md) — the other half of the voice surface.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One active dictation session** — starting a new session stops the previous one.
- **Model ids are the routing key** — if two providers advertise the same model id, the first registered provider owns it; configure `defaults.stt.provider` to disambiguate.
- **The desktop shell loads the default provider directly** — it does not run the dsh host/plugin manager, so third-party STT plugins installed in the backend profile are not reachable from desktop dictation.
- **No cross-process session sharing** — desktop dictation and backend gateway transcription each hold their own provider state.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

- Keep the core free of recognizer/model specifics; a new provider is a plugin registering an `STTProvider`, not a branch here.
- Keep state on the service instance — plugins interact through injected `stt` / `tts` Cordis services, never module globals.
- The sink channel names are the desktop renderer's IPC contract; changing them changes both processes.
- Platform gating belongs to the provider's `supported()` (sherpa-onnx requires Windows/Linux x64); do not probe native addons here.

</details>
