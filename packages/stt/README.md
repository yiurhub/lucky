---
description: "The speech recognition family map: the offline sherpa-onnx recognizer that turns PCM into text for the desktop's dictation and the backend's inbound voice messages."
kind: "package-group"
---

# stt/ — speech recognition family

English | [中文](README.zh.md)

## Summary

The STT family turns 16 kHz mono PCM into text offline, with no cloud and no API key. It caches sherpa-onnx models under `~/.lucky/voice-models/`, downloads them on first use, and decodes with a streaming Zipformer (live partials) or a Whisper model (one batch) — the same recognizer in both trees, because the desktop's dictation and the backend's inbound voice messages are one implementation. It is recognition only: microphone capture, playback and the model catalog live elsewhere.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`stt/`](stt/README.md) | The model layer (`listVoiceModels`, `downloadVoiceModel`, `removeVoiceModel`, pause/cancel) over the sherpa-onnx model dir, the streaming session (`startVoice`/`feedVoice`/`stopVoice`) and the one-shot `transcribePcm`, all reported through a `VoiceSink` | — (plain module: `@lucky/stt`) |

No package in this family registers a Cordis service: it is a workspace module imported by name. Nothing calls an init function — the recognizers load lazily on the first dictation or transcription, because the native addon behind them must not load in a process that never recognizes anything.

-----

<a id="related-documentation"></a>
## Related documentation

- [STT package reference](stt/README.md) — the sink contract, the two recognizers and the download state machine in full.
- [`client/contracts/src/app-config.ts`](../client/contracts/src/app-config.ts) — `VOICE_MODELS` / `resolveVoiceModel` / `hfMirrorUrl`: the catalog and the mirror rule this family reads and never copies.
- [`apps/desktop/src/stt.ts`](../../apps/desktop/src/stt.ts) — the Electron half: the IPC-facing flow main.ts registers, and the `WebContents` → `VoiceSink` adapter.
- [`client/ui-settings/src/general/voice-model-row.tsx`](../client/ui-settings/src/general/voice-model-row.tsx) — the settings panel that downloads, pauses and removes models over the same IPC.
- [`tts/`](../tts/README.md) — the other half of the voice surface: the synthesizer that answers with speech where this family listens for it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code.

- The family exists because the recognizer had to serve two trees: the desktop's main process owned it first, and the backend's inbound voice path needed the same one rather than a second. Keep it single-implementation — a new consumer calls `transcribePcm`, it does not grow its own decode.
- Model storage is process-global (`~/.lucky/voice-models/<id>/`): a model is downloaded once and read by every consumer, so nothing here is per-session.

</details>
