---
description: "The offline speech recognizer behind lucky's dictation and its inbound voice messages — the sherpa-onnx model cache and the streaming and Whisper recognizers over it."
kind: "package-reference"
---

# @lucky/stt

English | [中文](README.zh.md)

## Summary

Use this package to turn 16 kHz mono PCM into text with no network and no cloud. It caches sherpa-onnx models under `~/.lucky/voice-models/<id>/`, downloads them on first use (resumable, pausable, cancellable), and decodes audio with the model the user picked: a streaming Zipformer that emits live partials while somebody dictates, or a Whisper model that decodes the whole clip in one batch. It is Node-only and Electron-free, so both trees run the same recognizer — the desktop's main process drives a dictation through it and forwards every event to the renderer's window, and the backend transcribes an inbound voice message with one call. It also owns the two shapes of that: the streaming session (`startVoice` / `feedVoice` / `stopVoice`, partials included) and the one-shot `transcribePcm`. The model catalog itself is `@lucky/contracts/app-config`'s, shared with the settings panel, so a model added there is downloadable and selectable everywhere at once. The package recognizes speech only: it captures no audio, owns no microphone, has no voice-activity detection, and does not speak.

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

Every run reports to a `VoiceSink`: one call per event, carrying the channel names the desktop renderer already listens on.

```ts
type VoiceChannel = 'voice:status' | 'voice:listening' | 'voice:transcript' | 'voice:download-done'
type VoiceSink = (channel: VoiceChannel, payload?: unknown) => void
```

That is the whole of the Electron seam — the desktop's sink is `(channel, payload) => sender.send(channel, payload)` and nothing more, so the renderer sees the bytes it always has. A sink that throws (a destroyed window) is swallowed by the package: a consumer that has gone away cannot break a dictation. A caller with nothing to report to passes none, and `transcribePcm` defaults to one.

The `voice:status` payload is the typed one, `VoiceStatus` — `{ phase, progress?, message?, modelId? }` with `phase` from `StatusPhase` (`'downloading' | 'paused' | 'loading' | 'ready' | 'error'`); the other three carry the shapes their names imply (`voice:listening` a boolean, `voice:transcript` `{text, isFinal}`, `voice:download-done` `{modelId}`).

### Dictation (streaming session)

- **`startVoice(sink, opts)`** — `opts.modelId` defaults to the streaming Zipformer. Resolves once the recognizer is armed; a prior session (or an in-flight start) is torn down first. `voice:listening` is emitted `true` before the model download/load, so the input box can lock and paint the halo on the hotkey rather than on the load.
- **`feedVoice(buf)`** — one 16 kHz mono 16-bit PCM buffer, any size. Streaming models decode the chunk right away and emit `voice:transcript` `{isFinal:false}` at most every 100 ms; a Whisper model only accumulates. There is no session and no sink parameter: the live session holds the sink `startVoice` installed.
- **`stopVoice(sink)`** — flush and end. Streaming: signal end-of-input, drain the decoder, emit the final `{isFinal:true}` transcript. Whisper: decode everything accumulated and emit once. Safe with no session live (it is a no-op beyond moving the active session flag). The final transcript goes to the session's sink; the `voice:listening` `false` goes to the sink passed here.

### One-shot (an inbound voice message)

**`transcribePcm(pcm, opts?)`** — a whole clip in memory, trimmed text out (`''` when it holds no speech). `opts.modelId` defaults to the streaming model; `opts.sink` is optional. It reuses the cached recognizer, so a model a dictation already loaded costs one stream and no load. A model that is not on disk yet downloads first, reporting progress to the sink exactly as the dictation flow does.

### Model management

| Call | What it does |
|---|---|
| `listVoiceModels()` | Every catalog model with its `downloaded` flag and total `sizeBytes`. Read-only; safe to poll from the settings panel |
| `downloadVoiceModel(sink, modelId)` | Pre-download without arming a recognizer; emits `voice:download-done` unless the download paused. Network failures reject with `friendlyError`'s message rather than a raw error |
| `pauseVoiceDownload(modelId)` / `cancelVoiceDownload(modelId)` | Flip the running download's state; `false` when nothing is downloading. Cancel awaits the write handle's release before returning, so the caller can delete the partial |
| `removeVoiceModel(modelId)` | Delete the model directory and drop the cached recognizer |
| `supported()` | `win32`/`linux` on x64. Both entry points throw on other platforms before touching the addon |

| Location | Role |
|---|---|
| `~/.lucky/voice-models/<modelId>/` | The model files themselves, and a `.part` per file mid-download; the root comes from `getLuckyDir()` |
| `LUCKY_HF_MIRROR` (env) | Host swapped in for a failed `huggingface.co` fetch on the first retry; empty disables the fallback |
| `~/.lucky/voice-models/<modelId>/<file>.part` | A resume point, not garbage: the next download continues it with `Range: bytes=N-` |

### Observable success and failures

A run's phases are visible on the sink: `loading` when a recognizer is being constructed, `ready` when a session is armed, `downloading` with a cumulative 0-1 `progress` across the whole model (not per file), `paused` when a download stopped mid-batch, `error` with a message when arming failed. `downloadVoiceModel` never emits an error status — the promise rejects instead, because the settings panel awaits it and a status event would double-toast the same failure.

`transcribePcm` throws on an unsupported platform, on a model whose files are missing from the catalog's layout, and on a download failure; a decode that throws returns no text rather than a wrong one. `stopVoice` swallows a decode error and emits no transcript, which is what "nothing was heard" looks like.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains why the package looks the way it does; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

The package was lifted out of the desktop's main process, so the shape is the desktop's: one module, a module-level `session`, and a per-model recognizer cache. What the lift changed is the one Electron mention — `WebContents` became the `VoiceSink`, and the channel names were kept verbatim so that the desktop half is an adapter and not a translation.

Two recognizer kinds are decided in one place, `getRecognizer`, which returns the recognizer together with the kind it serves (`LoadedRecognizer`). Every later branch narrows on `kind` instead of re-deriving what the model is, and the two are loaded from one model spec's files by role (`encoder`/`decoder`/`joiner`/`token` matched against the file name), so a spec can be renamed without touching the loader.

Recognizers are cached per model id and never disposed — model load is the expensive step and stream creation is cheap, so a second dictation, and every `transcribePcm` after the first, is nearly free. `removeVoiceModel` is the only thing that drops one.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The sink contract, the model layer (`listVoiceModels`, `downloadVoiceModel`, `removeVoiceModel`, `ensureModel`, `download`), the recognizers, the streaming session and `transcribePcm` |
| [`src/sherpa-onnx-node.d.ts`](src/sherpa-onnx-node.d.ts) | The ambient types for the JS-only addon. `index.ts` references it, because a program that compiles this package resolves `sherpa-onnx-node` through this declaration and nothing else pulls it in |

### The two recognizers

The **streaming** path is an `OnlineRecognizer` over a Zipformer transducer with endpoint rules enabled (`rule1` 2.4 s / `rule2` 1.2 s trailing silence, `rule3` 20 s utterance). Each `feedVoice` accepts the waveform, drains `isReady`, and emits `committedText + partial` when that changes; at an endpoint it folds the partial into `committedText` and resets the decoder so the next segment transcribes fresh. A one-shot clip takes the same stream but never resets, so the whole clip reads as one continuous decode — which is why it wants short audio.

The **whisper** path is an `OfflineRecognizer`: chunks are accumulated as Float32 for the entire dictation and decoded once on stop, with `language: ''` (auto-detect) unless the spec pins one. No partials — one transcript, many languages.

`feedVoice` converts s16le to Float32 `[-1,1]` before either path: that division by 32768 is the whole input contract, and a scaling mistake here is silent garbage rather than an error.

### The model layer

`ensureModel` is the only writer of the model directory. It checks every file first (the fast path is a pile of `stat`s plus a stale-`.part` cleanup), then downloads file by file, reporting progress as a fraction of the whole model. Each file downloads through `download`, which follows redirects, resumes from an existing `.part` with a `Range` header, writes and renames — and a failed fetch is retried once against the mirror host before the error escapes.

Pause and cancel are per-model flags the download loop observes between chunk writes, not an abort at the socket layer: on pause the loop closes the write stream (not destroy — Windows releases the file handle before that callback, which is what keeps the next write from an `EPERM`) and keeps the `.part`; on cancel it deletes the partial and throws `已取消`. `downloadDone` is the promise a cancel awaits so the caller deletes a directory nobody is writing to.

### `transcribePcm`

The one-shot is a stream over the cached recognizer, not a session: nothing touches the module-level `session`, so a backend transcription and a desktop dictation can be in flight at once. Files are ensured first, which is the same download path the dictation flow uses — the first inbound voice message on a fresh install pays for the model.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [STT domain](../README.md) — where this package sits.
- [`apps/desktop/src/stt.ts`](../../../apps/desktop/src/stt.ts) — the Electron half: the IPC-facing flow main.ts registers, and the one `sinkFor(sender)` adapter.
- [`client/contracts/src/app-config.ts`](../../client/contracts/src/app-config.ts) — `VOICE_MODELS`, `resolveVoiceModel`, `HF_MIRROR_HOST` and `hfMirrorUrl`: the catalog this package reads and never copies.
- [`client/ui-settings/src/general/voice-model-row.tsx`](../../client/ui-settings/src/general/voice-model-row.tsx) — the settings panel that lists, downloads, pauses and removes these models over `window.lucky.voice`.
- [`api/rpc/media.ts`](../../api/server/src/rpc/media.ts) — the sibling capability's RPC handlers (`tts.*`), and the shape a recognition method would take.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. No tool exposes recognition to a model; the module is imported by the desktop's main process and by whichever backend path transcribes an inbound voice message.

#### KV Cache effect

None — nothing here reaches a request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **No voice-activity detection and no slicing** — `transcribePcm` decodes one buffer in one pass, so a long clip is the caller's to cut. The streaming model is at its best on the few seconds a voice message holds.
- **One model at a time per kind, one recognizer per model id** — the cache is keyed by id and never evicted; only `removeVoiceModel` drops an entry, so a user who switches between four models holds four recognizers in memory until the process restarts.
- **Whisper costs a second download** — it is a separate model in the catalog, not a mode of the streaming one, so multilingual batch recognition needs its own download before the first use.
- **The first use downloads in-band** — including the backend's first `transcribePcm`, which can hold a turn open for the length of a ~200 MB download on a fresh install.
- **The download is one connection at a time** — files are fetched sequentially with a single `https.get` each; a stalled fetch is not retried with a timeout, only replaced by the mirror attempt after the error.
- **Accuracy is the model's** — no punctuation restoration, no hotword/context biasing, no confidence output; whatever `getResult().text` holds is what the caller gets.
- **`~/.lucky/voice-models` is process-global** — two lucky processes share the directory and the `.part` files in it, with no lock between them.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code.

- The addon ships no `.d.ts` and is imported dynamically: `loadLib` exists because evaluating the module loads the native binary, which would crash a process start on a platform CI runs on. Keep the import lazy and keep it behind `supported()`.
- The ambient declaration is referenced, not merely placed beside the source — a `.d.ts` that is not in the program does not type anything, and this package is compiled from several programs (the desktop's check, the host program, the plugins program) that each include different trees.
- `sherpa-onnx-node` is declared here **and** in `apps/desktop/package.json`: the desktop's bundler inlines `@lucky/stt` into the main-process bundle and leaves the addon external, so the packaged app still has to stage it beside the bundle. Removing it from the desktop's dependencies breaks the installer, not the typecheck.
- The catalog stays in `@lucky/contracts` — the renderer's settings panel reads the same rows, and a copy here would be the second source of truth for what a model id means.
- The channel names are deliberately the desktop renderer's, not a neutral vocabulary: they are what the sink contract buys (an adapter of one line) and what a rewrite would cost.

</details>
