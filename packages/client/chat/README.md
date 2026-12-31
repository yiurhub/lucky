---
description: "The pet window's conversation surface: the streamed message bubble, the composer and its triggers, the command menu, and the turn client that drives them."
kind: "package-reference"
---

# @lucky/chat

English | [中文](README.zh.md)

## Summary

`@lucky/chat` is the pet window's conversation UI and the client that feeds it. `sse-client.ts` opens the turn stream and normalizes its frames into the `BubbleMessage` list the window renders; `bubble.tsx` renders one message — markdown, thinking rows, tool-status chips, file references — and `menu-view.tsx` renders the `/` and `@` menus above the composer; `input.tsx` is the composer itself, with its trigger detection and dictation. The package owns no state: the transcript lives in `@lucky/client-runtime`'s chat store, and the bubble HTML a tool produces rides in as data.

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

```tsx
import { Bubble, type BubbleMessage } from '@lucky/chat/bubble.js';
import { Input } from '@lucky/chat/input.js';
import { sendMessage, cancelActive, wasLastStreamInterrupted } from '@lucky/chat/sse-client.js';

<Bubble message={bubble} onHeightChange={report} />;
<Input onSubmit={sendMessage} disabled={streaming} />;
```

Every specifier carries `.js` and resolves through the package's `exports` map, which declares only the modules another tree imports — the barrel is not exposed.

### When to choose it

Reach for it from the pet window, or from a window that renders the same conversation. It is not a general chat component: it assumes the Live2D window's layout (a fixed-width transparent surface, a bubble stack that grows upward), and it drives the `@lucky/client-runtime` chat store rather than taking its state as props. A second conversation view with different chrome would need its own package rather than a parameterised version of this one.

The named surface is deliberately small: `bubble.js`, `bubble-message.js`, `bubble-stack.js`, `input.js`, `sse-client.js` and the generated-UI stylesheet are what a *window* needs, and each is one file. Nothing here is a primitive — those live in `@lucky/ui-primitives`.

### What `@lucky/chat` gives you

- **`bubble.js`** — `Bubble` and the `BubbleMessage` shape: markdown body, thinking row, tool-status chip, file-reference chips, and the height callback the window uses to resize itself.
- **`bubble-message.js`** — `sameBubbleMessage`: the field-level equality the pet window and bubble overlay use to skip re-rendering unchanged bubbles (kept out of `bubble.js` so the pet window does not pull the markdown renderer).
- **`bubble-stack.js`** — `buildBubbleStack`: the pure derivation the pet window pushes to the bubble overlay (active prose/tool/thinking/peer bubbles, one-shot notices, speech reveal, tool cap).
- **`input.js`** — the composer: text entry, the `/` command and `@` mention triggers, voice-dictation wiring and the send/interrupt control.
- **`sse-client.js`** — `sendMessage`, `cancelActive` and `wasLastStreamInterrupted`: the turn client over `chat.send` / `chat.cancel` RPC and the `/ws` WebSocket, its frame normalization and the reconnect-on-interrupt bookkeeping.
- **`generative-ui/`** — the card registry: the info, action and key-value cards, `UnknownCard` as the fallback, and the part-merge helpers beside them. `gu.css`, the stylesheet they are styled by, is the one entry the package exports from here, and the windows import it.

### Observable success and failures

A failed turn surfaces as an error bubble produced by the stream client, not as a thrown exception — the window stays interactive. `wasLastStreamInterrupted` is what lets the window tell a genuinely dead stream from a turn that is merely slow, and it is the only reason the pet reconnects instead of silently dropping a reply.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The split is transport versus presentation. `sse-client.ts` knows the wire — the frame kinds, the interrupt semantics, the reconnect — and it is the only module that talks to the backend. Everything else is a pure render over `BubbleMessage`. That is what lets a card renderer be added without touching the stream, and what keeps the bubble testable by handing it a message object.

### Source map

| File | Role |
|---|---|
| [`src/bubble.tsx`](src/bubble.tsx) | One message: markdown, thinking rows (dsh ReasoningRow + DisclosureRow shimmer), TTS sweep, tool chips, height reporting |
| [`src/bubble-message.ts`](src/bubble-message.ts) | Field-level equality for pushed bubble payloads (`sameBubbleMessage`) |
| [`src/bubble-stack.ts`](src/bubble-stack.ts) | Pure derivation of the overlay stack from chat state (streaming merge, thinking, speech reveal, notices, peer bubbles, tool cap) |
| [`src/input.tsx`](src/input.tsx) / [`src/input-trigger.tsx`](src/input-trigger.tsx) | The composer and its `/` + `@` trigger detection |
| [`src/menu-view.tsx`](src/menu-view.tsx) | The command and mention menus above the composer |
| [`src/sse-client.ts`](src/sse-client.ts) | The turn stream: send, cancel, interrupt detection, frame normalization |
| [`src/generative-ui/`](src/generative-ui) | The tool-card registry, its merge/render path and its stylesheet |

### The stream contract

The client starts a turn with the `chat.send` RPC and folds frames delivered on the `/ws` WebSocket (`chat.frame` / `chat.done` / `chat.error`, matched by `requestId`). Frames arrive as `client-tool:<name>` / `client-tool-end:<name>` pairs for tools the *renderer* executes (the Live2D stage tools) and as ordinary text deltas otherwise; the client's job is to fold both into one ordered `BubbleMessage` list. A tool's status is not text: `@lucky/client-runtime`'s `tool-bubble-html` builds the `anime` HTML the bubble injects, `tool-anime` animates it on mount, and the chat store re-pushes it when the call's end frame arrives.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ family](../README.md) — the domain, and how a window composes these packages.
- [client-runtime package](../runtime/README.md) — the chat store this package reads and the event bus it publishes on.
- [ui-primitives package](../ui-primitives/README.md) — the controls the composer is built from.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly and centrally: this is the surface every streamed reply lands on. The bubble renders whatever the model produced — markdown, thinking, tool calls — with a tool's own status drawn as an animated card rather than a line of text.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

These limits define when the package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **It assumes the pet window** — fixed width, transparent background, a bubble stack anchored to the bottom. Another conversation surface cannot reuse it without forking the layout.
- **State comes from the store, not props** — a caller cannot render a conversation the store does not hold, which rules out a preview or a diff view.
- **The chat frame transport is the only path** — a backend without the `chat.*` RPC and `/ws` push channel would need a second client, because the frame vocabulary is baked into `sse-client.ts`.
- **No browser end-to-end suite** — the stream client, stack derivation, bubble rendering and CSS animation contracts are covered by unit/jsdom tests; the real transparent-overlay compositing and live TTS audio are verified by running the app.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

These 18 files were `apps/desktop/renderer/chat/`, imported through an `@renderer/chat/*` alias. Two of their neighbours did not move with them: `bubble-api.ts` (the bubble facade) and `tool-anime.ts` went to `@lucky/client-runtime`, because the runtime *depends* on both and the dependency pointed the wrong way — the store produces the animated tool-status HTML the bubble renders. Moving them was the price of making the boundary one-directional, and it is the reason `stores/chat-store.ts` no longer reaches into the renderer.

</details>
