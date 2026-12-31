---
description: "Client plugin for the Ask window: the question popup that renders dsh-shaped AskUserQuestion requests with option lists, free-text answers, review, and cancel."
kind: "package-reference"
---

# @lucky/ui-window-ask

English | [中文](README.zh.md)

## Summary

`@lucky/ui-window-ask` provides the Ask window, the popup that opens when an agent asks the user one or more questions. It accepts dsh `AskUserQuestion`-shaped requests of one to four questions with optional headers, options, descriptions, multi-select, and a free-text answer field, and replies with `{ answers: [{ id, selected, custom? }] }`, where an empty array cancels. A single non-multi-select question submits as soon as an option is picked; multi-question or multi-select asks use tabs with a review tab and a sticky submit footer. The window is prewarmed, hides after replying, and never calls `window.close()` itself.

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

The package declares `lucky.client` (`platform: "web"`, `windows: ["ask"]`) and exports `./client` → `src/client.tsx` (plugin) plus `./ask.js` → `src/ask.tsx` (window component). The dedicated `ask.html` entry (`apps/web/src/entries/ask.tsx`) applies the theme and boots `@lucky/ui-theme/client` with this plugin at `windowName = 'ask'`; the plugin mounts `AskWindow` only in that document.

At runtime the desktop shell opens the window with `shell.ask.open(token)` and binds the request token through `shell.ask.bind()` / the `ask:bind` shell event. Request payloads follow `AskAnyRequestSchema` in `@lucky/contracts/ask-config.js` and arrive over the `lucky:ask` BroadcastChannel via `onAskRequest`; replies go through `askReply(token, { answers })`, then `shell.ask.close()`. `AskWindow` accepts `configOverride?: Partial<AskConfig>`, deep-merged over `ASK_DEFAULTS` by `mergeAskConfig`; the plugin mounts it without an override. Defaults include a 460×540 frameless `modal-panel` window, `behavior.closeOnEsc: true`, `behavior.maxRomanOptions: 12`, and `behavior.optionStaggerMs: 70`; `--ask-*` custom properties in `apps/web/src/style.css` set the timings and typography read by `style-console.css`. There is no user configuration.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.tsx` lazily imports `AskWindow` together with `@lucky/ui-window/style-console.css`; `apply(ctx)` returns unless `ctx.windowName === 'ask'`, then mounts the component inside `Suspense` through `mountWindow` from `@lucky/ui-window` as a fiber effect.

`src/ask.tsx` holds `AskWindow` and `MultiQuestionView`. `AskWindow` reads `shell.ask.bind()` and `ask:bind`, subscribes to `onAskRequest`, validates payloads with `AskAnyRequestSchema` (invalid payloads are logged and ignored), sends `{ answers: [] }` on `ask:cancel` or Escape when `closeOnEsc` is true, and guards replies with a `settled` ref; each request increments a `reqId` used as the view key so a reused prewarmed window clears drafts. The titlebar shows `Q. № NNN` derived from a stable hash of the first question text, or the idle title when waiting, and the waiting state shows a `§` glyph with localized copy.

`MultiQuestionView` keeps per-question `{ selected, custom }` drafts keyed by `id ?? question`. Options render with roman numerals up to `maxRomanOptions`; a trailing parenthesized recommendation marker such as `(recommended)` is split off into a badge without changing the answer label. Single-select picks replace the selection and advance to the next unanswered question, or submit immediately when the request has one non-multi-select question (with no Submit tab or footer in that case); multi-select picks toggle labels. The free-text field is always present and Enter submits a single-select answer or advances a multi-select one. The submit tab summarizes every answer and blocks submission until all questions are answered; `submit` encodes a single-select custom answer with `selected` cleared and a multi-select answer with both kept. `src/locales.ts` registers the `ask` namespace with `zh` and `en` messages.

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Plugin entry: Ask document detection and window mount |
| [`src/ask.tsx`](src/ask.tsx) | `AskWindow`, `MultiQuestionView`, request binding, reply encoding, title stamp |
| [`src/locales.ts`](src/locales.ts) | `ask` locale namespace |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [contracts package](../contracts/README.md) — `AskRequestSchema`, `AskReplySchema`, `ASK_DEFAULTS`, and `mergeAskConfig`.
- [ui-window-approval package](../ui-window-approval/README.md) — the sibling tool-approval interrupt window.
- [ui-window package](../ui-window/README.md) — `WindowShell`, `mountWindow`, and the console stylesheet.
- [client-runtime package](../runtime/README.md) — the shell host bridge, i18n store, and the ask channel.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no model context.

#### KV Cache effect

None; the window renders user-question prompts and never touches model requests or prompt text.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the Ask window needs special care. They are current constraints, not a task backlog.

- The window depends on the desktop shell for `shell.ask.bind()`, `open()`, and `close()`; in a plain browser tab it stays on the waiting placeholder and receives no questions.
- Request validation caps asks at 1–4 questions with up to 8 options each; a request outside `AskAnyRequestSchema` is rejected and logged, leaving the window waiting.
- The plugin mounts `AskWindow` with default configuration; the component's `configOverride` prop is not wired to persona or plugin settings today.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
