---
description: "The console's General home page: session routing and reasoning effort, working directory, appearance, language, updates, system prompt, chat input and voice input."
kind: "package-reference"
---

# @lucky/ui-settings-general

English | [中文](README.zh.md)

## Summary

The General page is the console's home settings page. It opens with a persona hero card showing the current persona, session and backend address, then groups the everyday preferences: the bound session and its reasoning effort, default working directory, navigation layout, appearance, interface language, desktop updates, remote service address, the user-level system prompt, chat input idle timeout and voice input. Most rows save immediately; the system prompt opens a markdown editor modal and desktop updates appear only when an update is available.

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

The package declares `lucky.client.windows = ["console"]` and registers the `general` page into `ctx.pages` (icon `nav-general`, order 10); it is the console's home page (`HOME_PAGE = 'general'`).

- **Hero card**: persona avatar or initial, name, character line, up to three trait chips, a warning badge when the persona has no Live2D model, session and persona counts, and the backend address pill.
- **Sessions & reasoning**: the session dropdown lists backend sessions and binds the followed session through `bindSession`; the reasoning effort slider appears only when dsh's session record exposes per-model reasoning metadata and writes `setSessionEffort` for the bound session.
- **Working directory**: a dropdown of agent workspaces (`getCwdConfig` / `setDefaultCwd`); empty keeps the backend process directory, and the backend only accepts existing directories. It applies when a pet chat or gateway conversation is created.
- **Navigation layout**: top capsule or sidebar, applied immediately. **Appearance**: light, dark or follow system, shared with all windows and the agents view. **Language**: the interface language switch applies to all windows immediately.
- **Service address**: the remote address field saves only `http://` or `https://` values; a desktop restart then loads from that address, and a remote lucky address is pasted with its `?token=` part.
- **System prompt**: opens a modal markdown editor for the connected agent's user-level instructions file; text is injected verbatim, and the persona plugin appends expression and emotion blocks separately.
- **Chat input**: idle timeout in seconds (minimum 1); a bubble appearing does not close the input and hiding keeps the draft.
- **Voice input**: enable toggle, auto-send toggle, hotkey capture (focus the button and press a combination; Esc cancels, Tab leaves) and, under the desktop shell, the offline model list with download, pause, resume, cancel, delete and set-default actions with progress.
- **Desktop updates** (desktop shell only): the card renders when a new release is available and offers the nightly/stable channel plus check, download and install-restart actions. Each release carries its matching agent packages (dsh today), so one update covers both.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.tsx` registers the page with `navigateTo`. `src/general-panel.tsx` owns state and data flow: `useStores` for UI settings and personas, `listSessions` / `getActiveSessionId` / `getSession` for sessions and per-model reasoning metadata, `getCwdConfig` / `setDefaultCwd` for the working directory, `getLive2dPrompt` / `setLive2dPrompt` for the system prompt, `updateSettings` for preference patches, and a `connectEvents` subscription (`sessionFilter: false`) that refreshes on session, config, gateway and runtime events. `src/general/overview.tsx` is the hero card, `src/general/layout.tsx` the `GroupCard` / `GroupRow` primitives, `src/general/effort-ultracode.tsx` the reasoning-effort slider with its canvas pixel field, `src/general/update-card.tsx` the desktop update card, `src/general/voice-model-row.tsx` the offline voice model list, and `src/general/locales.ts` plus `src/general/update-card-locales.ts` the bilingual copy. Theme comes from `@lucky/ui-theme`, navigation layout from `@lucky/ui-settings/appearance.js`, and language from `@lucky/client-runtime/i18n.js`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry and appearance/navigation hook.
- [@lucky/ui-theme](../ui-theme/README.md) — the light/dark/system theme runtime the appearance cubes drive.
- [@lucky/ui-primitives](../ui-primitives/README.md) — `Dropdown`, `Toggle`, `TextInput`, `CodeEditor`, `Skeleton` and icons.
- [@lucky/client-runtime](../runtime/README.md) — stores, session and config API clients, i18n and the shell bridge.
- [@lucky/ui-settings-personas](../ui-settings-personas/README.md) — the persona cards shown by the hero and bound per session.

-----

<a id="model-experience"></a>
## Model Experience

This package contributes no prompt section of its own, but it surfaces and edits model-affecting state: the bound session and its reasoning effort (from dsh's per-model reasoning metadata) and the connected agent's user-level system prompt, which the agent integration injects into every session. The persona's expression list and emotion tags are appended by the persona plugin, not by this page.

#### KV Cache effect

Editing the system prompt or reasoning effort changes the next request's prompt or model parameters and can invalidate cache reuse from that change onward; theme, language, navigation, chat-input, voice and update settings do not touch model context.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Voice-input hotkey capture and offline-model management render only under the desktop shell; in a browser tab the list is absent.
- The reasoning effort slider is omitted when the bound session has no per-model reasoning metadata (or no active session), and the working-directory dropdown has nothing to offer while the agent host is not ready.
- The remote service address field saves only values starting with `http://` or `https://`, and applying it requires a desktop restart.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
