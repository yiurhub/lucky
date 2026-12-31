---
description: "The console page for speech output: choosing the streaming audio decoder, managing TTS engines and the active engine, and curating the per-provider voice library."
kind: "package-reference"
---

# @lucky/ui-settings-tts

English | [中文](README.zh.md)

## Summary

Control how replies are voiced: choose the decoder for streaming playback, manage the TTS engines and pick the active one, and curate the voice library grouped by provider. Engines are the `input:['tts']` models of configured providers; switch the active engine or delete one, then add, edit, delete and select the voice the engine speaks with. FFmpeg downloads on demand from the decoder row.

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

The page is registered as the console's `tts` page (`order: 90`, icon `nav-tts`) and mounts only in the console window. Decoder and engine cards form a cool-tone studio rack beside the candy voice-card grid: the same 10px cadence, 14px radius and spring lift, with their own module anatomy — a hue-tinted icon well with a status LED, a mono engine ID and one meta line (stream shape plus URL host, or whole-file playback); provider icons stand in for the provider name and the active item uses a check disc instead of extra text. Decoder cards offer JS/WASM and FFmpeg; selecting FFmpeg while it is not installed starts the backend download instead of switching, and the card status changes when the backend announces the install finished. Engine switch and delete actions reveal on hover, and deleting the active engine makes the backend fall back to primary. The voice library has provider chips for providers with at least one TTS engine, voice cards showing name, ID and description, a delete action, and a set-current action for the active engine's provider; clicking a card edits it. Adding a voice picks a provider channel, requires an ID and display name, and previews the card live.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`tts-panel.tsx` reads `tts.engines`, `tts.voices` and `tts.decoders` on mount, on activation via `useRefreshOnActivate` and on refresh, and subscribes to the event socket: `gateway.ready` resyncs the decoder row, and `tts.decoders-changed` resyncs it and toasts a failed FFmpeg install. Decoder selection calls `setTtsDecoder` or, for an unavailable FFmpeg, `installFfmpeg`; engine switches and voice selection call `updateTtsEngine` (with `setActive: true` or `voice`), deletes call `deleteTtsEngine`, and voice add/edit/delete write through the TTS voice API, which answers with the provider's updated voice list so the registry updates without re-reading. `tts/voice-registry.tsx` derives the provider chips from the engines' `providerId`s (so a built-in engine such as `edge` still has a channel) and lights the active engine's current voice (explicit `voice` or the list's first entry).

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Console page registration (`tts`, order 90) |
| [`src/tts-panel.tsx`](src/tts-panel.tsx) | Decoder and engine rack cards, voice zone wiring, event socket |
| [`src/tts/voice-registry.tsx`](src/tts/voice-registry.tsx) | Provider-filtered voice cards, add/edit voice modals |
| [`src/tts/locales.ts`](src/tts/locales.ts) | `tts` namespace messages (zh/en) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry this page mounts through.
- [@lucky/tts](../../tts/tts/README.md) — the `tts` service seam and engine resolution.
- [@lucky/tts-default](../../tts/tts-default/README.md) — the default Edge and HTTP TTS provider plugin.
- [@lucky/ui-settings-providers](../ui-settings-providers/README.md) — where a TTS model and its request-body template are added to a provider.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly: the active engine and the voice selected for it decide how replies are voiced, while a persona's own engine and voice override them; this page changes audio synthesis routing, not model prompt text.

#### KV Cache effect

None — decoder, engine and voice changes affect playback and synthesis only, leaving the prompt prefix and its cache untouched.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- Engines cannot be created on this page: an engine is a model with `input:['tts']` added to a provider on the Models page, so an empty engine list cannot be filled here.
- The voice library only offers providers that currently have at least one TTS engine; removing a provider's last engine drops its channel chip.
- Selecting FFmpeg before the download completes does not switch decoders; the download runs in the backend and the row flips when it settles.
- The voice registry is stored in `~/.lucky/config.json` under `defaults.tts.voices`; deleting the active engine falls back to the backend's primary rather than choosing another engine here.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
