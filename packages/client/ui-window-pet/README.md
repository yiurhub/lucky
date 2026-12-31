---
description: "The pet window plugin: the Live2D companion window, its chat composer, action menu, bubble synchronization and tray rows."
kind: "package-reference"
---

# @lucky/ui-window-pet

English | [中文](README.zh.md)

## Summary

The pet window brings the Live2D companion to life: it renders the model stage, opens the action panel on right-click, hosts the chat composer, blocks input during ask and approval prompts, speaks replies through TTS, and accepts voice dictation and Live2D hotkeys. It projects the active conversation onto the bubbles overlay and reports whether the followed persona has an installed model so the desktop shell can show or hide the window. In the tray menu it provides the show/hide character and Quit rows.

<a id="use-this-package"></a>
## Use this package

`package.json` declares `lucky.client` with `windows: ["", "tray"]` and exports `./client`. In the tray document (`ctx.windowName === 'tray'`) the plugin registers two rows on `ctx.trayItems`. `core:pet` sits in the `windows` group at order 10 with the persona icon: it is visible only when `context.petAvailable` is true, its label switches between Show character and Hide character from `context.petVisible`, and it toggles the window through `shell.window.setPetVisible(!context.petVisible)`. `core:exit` sits in the `system` group at order 1000 with the exit icon and calls `quitApp()`.

In the pet document (`ctx.windowName === ''`) `mountPetWindow` runs: it preloads the Live2D stage runtime, registers seven `ctx.petActions` menu plugins (persona, voice, motions and expressions plus expression-stack undo and reset, always-on-top, console, agents, exit), registers the six slot plugins (`pet.stage`, `pet.input`, `pet.actions`, `pet.toasts`, `pet.surfaces`, `pet.overlay`) and mounts the root inside `StoresProvider`. `InitEffects` starts `useInit()`, and `PetModelAvailability` reports `hasModel` to the shell through `shell.window.setPetModelAvailable(hasModel)` whenever it resolves. The window body lazy-loads after the tiny root paints.

The stage shows a loading indicator while the persona loads and an initialization error with a hint when `initError` is set. Right-click opens the vertical action panel at the character's head anchor, double-click toggles the chat composer (blocked while an ask or approval window is pending), and a single click closes open panels. The composer comes from `@lucky/chat/input.js`: sending a message cancels any active turn, resets the TTS queue, pushes the user bubble and starts `sendMessage`. The `/clear` command resets the store and reloads the session transcript from disk.

The window follows one session: switching the active session clears and reseeds the bubble stack from `getSessionMessages` (newest `CHAT_LIMITS.maxMessages`, compact mode), and server events from other sessions are ignored. `BubbleSync` projects only pet-surface turns into the overlay through `BroadcastChannel('lucky:bubbles')` — coalesced per animation frame and skipped when nothing visible changed — raises the overlay with `shell.bubble.show()` when a new bubble starts, and pushes the stage's head anchor through `shell.bubble.pushAnchor`. `live2d.dispatch` events apply motion and expression intents, and `tts.speak` events speak settled turns produced by other surfaces when auto-play is on.

Ask and approval windows block the composer while pending; a reply resumes the turn through `sendMessage({ resume })` only when this window's stream was interrupted or the backend reports a parked session. Persona bind requests from the flyout write `bindSessionPersona` here, so closing the flyout cannot abort a switch. Voice dictation supports a window-local push-to-talk hotkey while the pet is focused and no text field is active, or an OS-wide toggle accelerator through `shell.voice.hotkey` when the configured hotkey includes a modifier; Escape aborts dictation. Live2D hotkey bindings run window-scoped in this window and global-scoped through `shell.live2d.hotkeys`. Client-side Live2D tools (`LIVE2D_TOOLS`) and plugin tools from `ctx.petTools` execute locally when their `client-tool:<name>` frames arrive, and plugin surfaces registered on `ctx.petSurfaces` render into the `pet.surfaces` or `pet.overlay` slot.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The pet document is a Cordis composition rather than a hardcoded tree. `mountPetWindow` registers the menu plugins (each one `ctx.petActions` entry under `src/menu/`) and six slot plugins that fill the named slots the window root renders through `Slot`; `pet-view.ts` carries the shared `PetView` context (persona, init error, head anchor, toasts and callbacks) to the slot components. The root subscribes only to the store slices its chrome reads, while `BubbleSync` is a null-rendering leaf subscribed to the chat slice, so streamed commits re-render the bubble bridge without touching the stage or chrome. The pet document and its heavy imports (`@lucky/chat`, `@lucky/live2d-stage`, `pet.tsx`) load only in the pet document, keeping the tray document's chunk graph small.

The chat path is event-driven: `sendMessage` from `@lucky/chat/sse-client.js` emits the `chat:ai-*`, thinking, tool and delegate bus events; the pet window applies them to the chat store, the TTS queue plays sentences concurrently and exposes `onSpeaking` as the speech clock, and `BubbleSync` calls `deriveBubbleStack` from `@lucky/chat/bubble-stack.js` before posting the result. The overlay is raised only when the newest bubble id changes, and the latest anchor is retained so a reloaded overlay's `hello` can be re-anchored.

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Client plugin entry: tray rows in the tray document, `mountPetWindow` in the pet document |
| [`src/pet-window.tsx`](src/pet-window.tsx) | Mounts the pet root, `StoresProvider`, slot and menu registration, and model-availability reporting |
| [`src/pet.tsx`](src/pet.tsx) | The pet window body: turn, TTS, voice, hotkey and approval effects, session seeding and `BubbleSync` |
| [`src/pet-slots.tsx`](src/pet-slots.tsx) | Built-in slot components: stage placeholder, chat composer, action panel, toasts and plugin surfaces |
| [`src/pet-view.ts`](src/pet-view.ts) | `PetView` shared state and React context the slot plugins read |
| [`src/menu/`](src/menu) | `ctx.petActions` plugins (persona, voice, Live2D, pin, console, agents, exit) and pet locales |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-window-flyout package](../ui-window-flyout/README.md) — the persona, voice and motion/expression flyouts the pet's action panel opens.
- [ui-window-bubbles package](../ui-window-bubbles/README.md) — the overlay window that renders the bubble stack the pet pushes.
- [live2d-stage package](../live2d-stage/README.md) — the Live2D stage controller, head anchor reporting and lip-sync target.
- [chat package](../chat/README.md) — the composer, bubble rendering, stack projection and turn client the pet window uses.
- [runtime package](../runtime/README.md) — the stores, event bus, TTS queue, voice dictation and host bridge.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders a window only and contributes no model context.

#### KV Cache effect

None — the window renders the companion and sends user turns, but it does not add to or reorder the model prompt or conversation prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe which turns and inputs the pet window owns. They are current package constraints, not a task backlog.

- **Only pet-surface turns reach the bubble overlay** — a reply streamed from the settings console or agents panel never appears over the character.
- **Ask and approval verdicts are owner-guarded** — a reply resumes only the stream this window interrupted or the parked session the backend reports; replies owned by another window are ignored.
- **Bare-key voice push-to-talk is window-local** — it works only while the pet window is focused with no text field active; only modifier combinations register as OS-wide accelerators.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
