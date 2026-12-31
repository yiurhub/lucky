---
description: "The pet window's conversation surface: the streamed message bubble, the bubble-stack projection, the composer and its triggers, the command menu, and the turn client that drives them."
kind: "package-reference"
---

# @lucky/chat

English | [中文](README.zh.md)

## Summary

`@lucky/chat` provides the companion's conversation surface: a safe-markdown bubble with thinking rows, animated tool-status cards and TTS-synced reveal; a pure projection that turns chat state into the visible overlay stack; and a composer with `/` command and `@` file and session menus. Every reply streams into the shared chat store, while tool-generated HTML and speech marks arrive as display data. Its turn client sends and cancels turns, routes streamed frames to the chat store, and guards ask and approval resumes.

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
import { deriveBubbleStack } from '@lucky/chat/bubble-stack.js';
import { sendMessage, cancelActive, wasLastStreamInterrupted } from '@lucky/chat/sse-client.js';

const stack: BubbleMessage[] = deriveBubbleStack(chatState, speech, speechActive, speechMeta);
<Bubble msg={bubble} indexFromNewest={0} trailSide="right" onDismiss={dismiss} onFadeDone={drop} />;
<Input />;
await sendMessage({ message: 'Hello' });
```

Every specifier carries `.js` and resolves through the package's `exports` map, which declares only the modules another tree imports — the barrel is not exposed.

### When to choose it

Reach for it from the pet window, or from a window that renders the same conversation. It is not a general chat component: it assumes the Live2D window's layout (a fixed-width transparent surface, a bubble stack that grows upward), and its composer drives the `@lucky/client-runtime` chat store rather than taking its state as props. A second conversation view with different chrome would need its own package rather than a parameterised version of this one.

The exported surface is deliberately small: `bubble.js`, `bubble-stack.js`, `input.js`, `sse-client.js`, `tts-sweep.js`, `locales.js`, the generative-UI types and its stylesheet — the pieces a *window* imports. Nothing here is a primitive — those live in `@lucky/ui-primitives`.

### What `@lucky/chat` gives you

- **`bubble.js`** — `Bubble` and the `BubbleMessage` shape: a markdown body rendered by dsh's `MarkdownText` (semantic React output, streaming parse, KaTeX and code fences, `html: false` and safe-link handling built in) with localized chrome labels from `@lucky/ui-primitives/markdown-labels.js`; the dsh Think row (`kind: 'thinking'`); animated tool-status HTML (`anime`); TTS-synced reveal with the sounding sweep (`speech`, the sweep span wrapped over the rendered text nodes); dismiss and exit-animation hooks; and the newest bubble's trail dots. `sameBubbleMessage` and `areBubblePropsEqual` implement its memo comparator.
- **`bubble-stack.js`** — `deriveBubbleStack` and `bubbleIsSpeaking`: the pure projection of the chat slice onto the overlay's visible bubble stack — active prose after the last user message, committed think and tool rows, per-peer streams, the live reasoning row, the loading-placeholder rule and each spoken prose bubble's own TTS reveal range (`BubbleSpeechMeta` map). A prose bubble whose TTS is still sounding keeps the stage and later prose bubbles queue behind it until its audio ends; `bubbleIsSpeaking` is the shared hold check the overlay uses for retirement. Think and tool rows cap at `CHAT_LIMITS.maxVisible` / `maxToolBubbles`; prose is never capped, and the sounding prose bubble takes the primary (newest) slot.
- **`input.js`** — `Input()`: the composer, which takes no props and reads the chat and UI stores. Enter or voice auto-send pushes the user bubble and emits `chat:user-sent`; Escape, outside blur or the configured idle delay closes it while the draft persists; the stop button during a turn calls `cancelActive`; voice transcripts replace the field. It wires the `/` command and `@` file and session mention menus from `input-trigger.tsx` and `menu-view.tsx`, and `Shift+Enter` inserts a newline.
- **`sse-client.js`** — `sendMessage`, `cancelActive` and `wasLastStreamInterrupted`: the turn client over the `chat.send` and `chat.cancel` RPC plus the `/ws` frame channel, its frame normalization, and the interrupted-stream flag used by the pet window's approval and ask resume guard.
- **`tts-sweep.js`** — `wrapSounding`: locates the sounding sentence's plain text in the rendered markdown DOM and wraps its text-node segments in the sweep span, so the voice highlight works on React-rendered markdown without touching the markdown source.
- **`generative-ui/`** — the internal card registry: `info`, `action` and `kv` cards, `UnknownCard` as the fallback for unknown names or failed prop validation, `GuCard` as the router, and `mergeGuParts` / `removeGuParts` for part merging. Of this directory the package exports only `generative-ui/gu.css` (the stylesheet the app imports) and `generative-ui/types.js`.
- **`locales.js`** — the `chat` message namespace in Chinese and English, registered through `@lucky/client-runtime/i18n.js`.

### Observable success and failures

A failed turn surfaces as a `ui:toast` notice with the classified error copy and a retry action — auth errors offer opening the console — rather than a thrown exception, so the window stays interactive. Error and warning `tips` frames render as display-only one-shot bubbles. `wasLastStreamInterrupted` is set when a `permission` or `ask` frame interrupts the stream and cleared on the next `sendMessage` or `cancelActive`; the pet window checks it so only the stream's owner resumes a parked turn instead of another window racing it. A mid-speech interruption prepends the speech-interrupted note to the next model-bound message once.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The split is transport versus presentation. `sse-client.ts` owns the wire: it calls `streamChat` from `@lucky/client-runtime`, consumes the backend's frame sequence, maps frames to bus events through the `bubble` facade and the chat store, dispatches `client-tool:<name>` events for renderer-executed tools, and opens the OS approval and ask windows. `bubble-stack.ts` is a pure function over the chat slice plus TTS speech state, so the pet window can derive the overlay payload without any rendering. `bubble.tsx` is a pure render over `BubbleMessage`, which keeps card renderers independent of the stream and lets a bubble be tested from a message object. The composer (`input.tsx`, `input-trigger.tsx`, `menu-view.tsx`) is the one stateful UI leaf, reading the stores and emitting bus events rather than accepting props.

### Source map

| File | Role |
|---|---|
| [`src/bubble.tsx`](src/bubble.tsx) | One message: safe markdown, Think row, tool-status anime, TTS reveal, trail dots |
| [`src/bubble-stack.ts`](src/bubble-stack.ts) | Projection of chat state onto the visible overlay stack |
| [`src/input.tsx`](src/input.tsx) / [`src/input-trigger.tsx`](src/input-trigger.tsx) | The composer and its `/` + `@` trigger detection and pipeline |
| [`src/menu-view.tsx`](src/menu-view.tsx) | The command and mention menu view above the composer |
| [`src/tts-sweep.ts`](src/tts-sweep.ts) | DOM sweep wrapper for the sounding sentence (`wrapSounding`) |
| [`src/sse-client.ts`](src/sse-client.ts) | The turn client: send, cancel, frame normalization, interrupted-stream flag |
| [`src/generative-ui/`](src/generative-ui) | The tool-card registry, its merge and render path, and its stylesheet |
| [`src/locales.ts`](src/locales.ts) | The `chat` i18n namespace |

### The stream contract

The client starts a turn with the `chat.send` RPC and listens on the `/ws` WebSocket for frames delivered for that `requestId` (`chat.frame`, `chat.done` and `chat.error`); the transport lives in `@lucky/client-runtime/apis/chat.js` and `sse-client.ts` consumes the frames. `content` frames push tokens into the active bubble writer; `tool_call` and `tool_group` frames open and close tool bubbles; `thinking` and `thought` frames drive the live reasoning phase and its thought label; `tips` renders error and warning lines; `permission` and `ask` open the OS windows and mark the stream interrupted. Tools the renderer executes (the Live2D stage tools) emit `client-tool:<name>` once per call, paired with `client-tool-end:<name>` when the call completes, while peer streams use `bubble.openAgent(name)` and land in the per-peer buffer. When no live prose exists yet, the stack projects an empty loading bubble; a reasoning row, committed row or peer bubble supersedes it.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ family](../README.md) — the domain, and how a window composes these packages.
- [client-runtime package](../runtime/README.md) — the chat store this package reads and the event bus it publishes on.
- [ui-primitives package](../ui-primitives/README.md) — the controls the composer is built from.
- [ui-components package](../ui-components/README.md) — the bubble overlay that composes `Bubble` and `BubbleMessage`.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly and centrally: `@lucky/chat` contributes no model context of its own, but it is the surface every streamed reply lands on. The bubble renders whatever the model produced — safe markdown, Think rows, tool-status cards — while the composer sends the user's turns.

#### KV Cache effect

None — the chat surface presents streamed output and sends user turns; it never alters the model prompt or conversation prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **It assumes the pet window** — fixed width, transparent background, a bubble stack anchored to the bottom. Another conversation surface cannot reuse it without forking the layout.
- **The composer reads the stores, not props** — `Input()` takes no props and drives the `@lucky/client-runtime` chat store, so it cannot be embedded outside a `StoresProvider` window or rendered against a preview transcript.
- **The stream vocabulary is fixed** — `sse-client.ts` and `@lucky/client-runtime/apis/chat.js` assume the backend's `chat.send` and `chat.cancel` RPC and `/ws` frame kinds; a different backend would need a second client.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
