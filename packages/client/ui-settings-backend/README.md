---
description: "The console's Config page: an editable form for the frontend Live2D preferences and a read-only structured view of the backend config.json."
kind: "package-reference"
---

# @lucky/ui-settings-backend

English | [中文](README.zh.md)

## Summary

The Config page presents lucky's two configuration sources in one panel, switched with a capsule tab: Frontend Live2D and Backend Config. The frontend source edits the client's Live2D preferences — always-on-top, TTS playback, voice input, chat-input idle delay — and shows the server address read-only. The backend source renders a read-only structured view of `~/.lucky/config.json`: default TTS engine, API port, agent runtime and session-to-persona bindings. Both sources can be refreshed, have their file path copied and be exported as JSON.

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

The package declares `lucky.client.windows = ["console"]` and registers the `backend` page into `ctx.pages` (icon `nav-backend`, order 125); the navigation label is Config.

- The header holds the source switch, Refresh (re-runs the active source's load) and Export JSON (downloads the loaded document as `lucky-live2d-config.json` or `lucky-backend-config.json`).
- The path chip names the active file and offers copy to clipboard; both sources carry a Live tag and reload from the desktop or backend instead of a retry timer.
- Frontend rows save on change through `updateSettings`: appearance (always on top), speech synthesis (enable, auto-play, speed 0.5–2, volume 0–1, clamped on blur), voice input (enable, auto-send; hotkey and recognition model shown read-only with a pointer to General), input (idle delay in ms, minimum 1000) and the read-only server address.
- Backend rows render `defaults.tts.primary`, `api.port`, `agent.runtime` (shown as `dsh` when unset) and each session → persona binding; the hint states the file is edited directly and reloads on mtime change.
- A status-0 backend read shows Backend unreachable with the resolved backend address; the panel re-probes on the `gateway.ready` and `config.changed` events.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.tsx` registers the page lazily. `src/backend-panel.tsx` runs an independent load state machine per source (`loading` / `ok` / `error` with HTTP status), loads the frontend copy with `getSettings()` and the backend copy with `exportConfig()`, subscribes to the event socket (`sessionFilter: false`) for `gateway.ready` and `config.changed`, and animates source transitions with animejs unless reduced motion is requested. `src/frontend-settings.tsx` renders the editable form and calls `updateSettings` from `@lucky/client-runtime/stores/index.js`; `src/locales.ts` holds the bilingual copy and `src/backend-panel.module.css` plus `src/frontend-settings.module.css` the scoped styles.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry and scoped-style helper.
- [@lucky/ui-primitives](../ui-primitives/README.md) — `Tabs`, `Toggle`, `TextInput`, `EmptyState` and the refresh button.
- [@lucky/client-runtime](../runtime/README.md) — the settings store and config API client used for reads and writes.
- [@lucky/ui-settings-general](../ui-settings-general/README.md) — where the hotkey and offline voice models are edited.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders a console page only and contributes no model context.

#### KV Cache effect

It contributes no model context, so it has no effect on the KV cache.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The backend source is read-only: `config.json` must be edited on disk, and the page reflects changes only after the backend reloads and emits `config.changed`.
- The backend view renders a curated subset of `config.json` (TTS default engine, API port, agent runtime, session-to-persona bindings); other sections are visible only in the exported JSON.
- Voice hotkey and recognition model are read-only on the frontend source; they are changed from the General page.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
