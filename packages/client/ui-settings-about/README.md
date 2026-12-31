---
description: "The console's About page: client version and runtime facts, a hotkey reference, and a confirmed reset of client preferences."
kind: "package-reference"
---

# @lucky/ui-settings-about

English | [中文](README.zh.md)

## Summary

The About page shows which lucky desktop build and platform the windows are running on, together with the current server URL, session, persona and persona voice. It lists the pet window's fixed mouse and keyboard shortcuts. A danger-zone action resets client preferences to their defaults after a confirmation modal, leaving personas and conversation history untouched.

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

The package declares `lucky.client.windows = ["console"]` and registers the `about` page into `ctx.pages` (icon `nav-about`, order 130), so it appears as About in the settings navigation of the console window.

- **Version** shows the `lucky-live2d` version and the Electron, Node and platform strings reported by the desktop shell bridge; **Platform** sits beside it.
- **Runtime** shows the configured server URL, the current session id, the current persona name with its id, and the persona voice.
- **Hotkeys** is a read-only reference: double-click the persona to toggle the chat input, Esc to close the window or input, Enter to send, Shift + Enter for a new line, right-click to open the motion panel.
- **Danger zone** offers Reset all settings: a confirmation modal explains that only client preferences (voice input, TTS, chat input, window behavior) return to defaults; the current persona and conversation history are unaffected, and a toast confirms.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.tsx` guards on `ctx.windowName === 'console'`, registers the page with a lazy `prefetch` and renders `AboutPanel`. `src/about-panel.tsx` reads `shell.system.info()` once when the desktop shell bridge exists, subscribes to the UI and persona stores for the runtime rows, and calls `updateSettings(defaultClientSettings())` from `@lucky/client-runtime/stores/index.js` on reset. Styling uses `makeScoped` from `@lucky/ui-settings/scoped.js` over `src/about-panel.module.css`; `src/locales.ts` holds the bilingual copy.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry this page registers into.
- [@lucky/ui-primitives](../ui-primitives/README.md) — the `DataRow`, `Button`, `Modal`, `Skeleton` and `Icon` components used here.
- [@lucky/client-runtime](../runtime/README.md) — stores, the shell bridge, i18n and the settings writer.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders a console page only and contributes no model context.

#### KV Cache effect

It contributes no model context, so it has no effect on the KV cache.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Version and platform rows read the desktop shell bridge; in a plain browser tab the rows stay on the loading skeleton instead of reporting versions.
- Reset restores only client preferences; persona bindings, model selection, gateway configuration and backend `config.json` are not touched.
- The shortcut list is reference copy; only the voice-input hotkey is editable, and it is re-recorded on the General page.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
