# Conversation and session defensive patterns

## Chat store (`packages/client/runtime/src/stores/chat-store.ts`)

- `ai-start` appends the prose placeholder with its speaker id; every later transition that rewrites the tail must keep that placeholder object/id when it is the trailing empty prose message (`commitThinking`), otherwise `speechMeta` lookups miss and TTS reveal/sweep/queue silently drop.
- `ai-token` merges into the trailing prose message; a token arriving while a reasoning phase is active commits the Think row first, preserving the placeholder.
- One-shot system notices live in `notices` (own channel `chat:ai-notice`, `push-notice`/`remove-notice`, `NOTICE_LIFETIME_MS`), never in `streaming`/`messages`; `push-user`/`reset` clear them. They must never emit a turn boundary (`ai-end`).
- `reset`/hydrate clears live streaming and sets `hydrated` so projections treat loaded history as history (only notices reach the overlay).
- `MAX_MESSAGES` trimming never touches the live round: `trimMessages` drops only rows before the last user message, so a multi-step turn keeps every Think/prose/tool row — and the TTS speech bases keyed to them — however long it runs.

## Bubble projection (`packages/client/chat/src/bubble-stack.ts`)

- `speech` fields exist only for spoken prose while the turn's speech is active; once speech drains, fields drop and full text paints.
- `bubbleSpeech`: reveal is `clamp(absolute - meta.base, 0, text.length)`; `current` belongs only to the bubble whose raw range ends at the sounding segment (`absolute > base && absolute <= end`).
- Queue gate: a visible prose bubble that is still speaking blocks LATER spoken prose bubbles (they queue and appear when it finishes). Tool/thinking/notice/peer rows keep their slots; TTS-off prose has no `speech` and passes through.
- `bubbleIsSpeaking` = `revealTo < text.length || current !== null` for prose with a `speech` field.
- Display cap: Think/tool rows are capped (`maxVisible` intermediate rows, `maxToolBubbles` tool rows); prose is never capped. The sounding prose bubble takes the primary (last) slot and later prose stays queued behind it.
- A live Think row supersedes the empty prose placeholder; the placeholder must survive as a message so it reappears with the streamed text.

## Overlay reducer (`packages/client/ui-components/src/bubble-overlay.tsx`)

- `set-messages` replaces the stack with the pushed payload (minus `dead`); it does NOT mark missing bubbles dead. Only `drop` (after fade completes) records dead ids.
- `retiring` countdowns: a survivor that loses the newest slot starts its 3s window; a speaking bubble is removed from `retiring` (kept until its speech ends). `mark-retiring` (on `ai-end`) retires every rendered bubble regardless of speech — `ai-end` is authoritative after the voice drained.
- `unchanged` early-return reuses prior entries for memoized bubbles; an empty stack bumps `pushes` so the hide effect (`shell.bubble.empty()`) runs.

## TTS queue and pet (`packages/client/runtime/src/tts/queue.ts`, `packages/client/ui-window-pet/src/pet.tsx`)

- `speechMetaRef` maps each `ai-start` id to `{ base: rawOffset at start, speak }`; ids are evicted past 64. Every prose bubble must have its meta or it renders as plain text.
- `speechTurnRef` guards the `whenIdle().then(endSpeech…)` continuation: bump it on user send and on every `ai-start`, and bail when it changed — a stale turn must not clear the next turn's speech hold/overlay.
- `rawTotal` (raw offset) resets only through `clearSpeech()` (`reset()`/`endSpeech()`), never patch it ad hoc.
- `onUserSent`: cancel active stream → bump generation → `await ttsQueue.reset()` → `setSpeechActive(true)` → `sendMessage` (which emits `ai-start` with `speak: true`).
- `chat:ai-start` with `speak: false` (display-only) must not set `speakRef`/speech hold for the live turn; notices ride `chat:ai-notice`.
- The overlay auto-fade (`ai-end` postMessage) fires exactly once per turn: TTS on → after `whenIdle` drains; TTS off → immediately.

## Frames and transport

- `streamChat` frames: `content` → prose; `thinking` → live phase; `tool_call` first sighting closes the prose writer then opens the tool row; `thought` empty subject clears the phase at turn end; `tips` → toast. `chat:done` stops the request gate; `chat.error`/error frames route through `handleError`.
- Message/stream frames carry `requestId`; never mix frames from another request or session. Session switching changes the bound session id and reloads history (hydrate).
- `packages/dsh/core` firehose pushes reasoning FIRST then text for settled messages; live deltas ride `agent/assistant-stream` only while a hub exists for the session.
