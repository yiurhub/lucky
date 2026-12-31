---
description: "The bubbles overlay window plugin: renders the pet conversation's streamed bubbles above the character in a click-through window."
kind: "package-reference"
---

# @lucky/ui-window-bubbles

English | [中文](README.zh.md)

## Summary

The `bubbles` overlay shows the companion's conversation above the character — streamed prose, thinking rows, tool-status bubbles and peer replies — in a transparent, click-through window owned by the desktop shell. The pet window supplies the stack and the head anchor over a broadcast channel, so the overlay holds no chat state of its own. At most `CHAT_LIMITS.maxVisible` bubbles appear at once, and each bubble retires three seconds after it stops being the newest or its round ends.

<a id="use-this-package"></a>
## Use this package

The package is a built-in client plugin: `package.json` declares `lucky.client` with `windows: ["bubbles"]` and exports `./client`. The web application's plugin composition loads it only in the `bubbles` document (`ctx.windowName === 'bubbles'`); every other document ignores it. The plugin lazy-loads `BubbleOverlay` from `@lucky/ui-components/bubble-overlay.js` and mounts it through `mountWindow` from `@lucky/ui-window/mount.js`.

In the desktop shell the window is fullscreen, transparent, always-on-top and click-through. The pet window calls `shell.bubble.show()` when a new bubble starts, and the overlay calls `shell.bubble.empty()` when the last bubble leaves, so an idle overlay costs no compositor work. On mount the overlay posts `hello` on the `lucky:bubbles` channel; the pet replies with the current stack, pushes the head anchor again through `shell.bubble.pushAnchor`, and re-shows the window if bubbles are already present. An `ai-end` message on the channel starts the retirement countdown for every visible bubble. Bubbles are display-only — the window never receives pointer input.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The overlay is a stateless projection with a small local reducer. [`BubbleOverlay`](../ui-components/src/bubble-overlay.tsx) listens for messages on `BroadcastChannel('lucky:bubbles')` and for the shell's `bubble:anchor` event, then applies each `set-messages` update through `overlayReducer`. The reducer slices the payload to the newest `CHAT_LIMITS.maxVisible` entries, remembers a bounded set of already-destroyed bubble ids so a reshuffled payload cannot revive a retired bubble, and tracks `retiring` and `fading` ids separately. A bubble that loses the newest slot starts a `BUBBLE_LIFETIME_MS` (3,000 ms) countdown and is removed once its exit animation calls `onFadeDone`.

A fullscreen WebGL canvas is mounted only while at least one bubble is visible, because the transparent window needs a WebGL surface to composite on Windows; the surface is released as soon as the stack empties. Each bubble renders through [`Bubble`](../chat/src/bubble.tsx) from `@lucky/chat/bubble.js`, and the stack is placed on the side of the head opposite the model so it never covers the character. Until the pet reports a head anchor, the stack falls back to the window's horizontal center and 40% of its height.

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Client plugin entry; mounts `BubbleOverlay` for the `bubbles` document |
| [`../ui-components/src/bubble-overlay.tsx`](../ui-components/src/bubble-overlay.tsx) | The overlay reducer, channel and anchor wiring, WebGL surface and stack layout |
| [`../chat/src/bubble.tsx`](../chat/src/bubble.tsx) | The single-bubble renderer the overlay composes |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-window package](../ui-window/README.md) — the shared `mountWindow` helper every window plugin mounts through.
- [ui-components package](../ui-components/README.md) — `BubbleOverlay` and the other composed widgets the windows share.
- [chat package](../chat/README.md) — `Bubble`, `BubbleMessage` and `deriveBubbleStack`, which produce and render the stack.
- [ui-window-pet package](../ui-window-pet/README.md) — the window that owns the chat state and pushes bubbles to this overlay.

-----

<a id="model-experience"></a>
## Model Experience

This window displays model-originated content: the assistant's streamed prose, thinking rows, tool-status bubbles and delegated peer replies produced during a turn. It contributes no model context, tools or prompt sections of its own and only presents output the backend has already produced.

#### KV Cache effect

None — the overlay is read-only presentation of streamed output and never alters the model prompt or conversation prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe what the overlay does not cover. They are current package constraints, not a task backlog.

- **Everything shown comes from the pet window** — closing or reloading the pet leaves the overlay empty until the pet re-pushes state; the overlay cannot read a transcript on its own.
- **Bubbles are non-interactive** — the window is click-through and ignores mouse events, so links and controls inside a bubble cannot be clicked.
- **The stack is capped and short-lived** — at most `CHAT_LIMITS.maxVisible` bubbles render at once, and a bubble retires three seconds after it stops being the newest or its round ends.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
