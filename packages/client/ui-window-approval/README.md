---
description: "Client plugin for the Approval window: the tool-call decision popup with structured arguments, a lazy diff preview, and deny / allow-once / allow-always verdicts."
kind: "package-reference"
---

# @lucky/ui-window-approval

English | [中文](README.zh.md)

## Summary

`@lucky/ui-window-approval` provides the Approval window, an independent popup that opens when an agent tool call pauses for a human decision. It shows the tool name, optional sandbox and preset chips, a reason line, structured argument rows, and a lazily loaded diff preview when the request carries one. The user answers with Deny (also Esc or close), Allow once, or Allow always; the verdict ships as dsh's `allowed-once` / `rejected` decisions or Lucky's rule-persisting `allowed-always` extension. The window never closes itself — the desktop shell closes it after the reply lands.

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

The package declares `lucky.client` (`platform: "web"`, `windows: ["approval"]`) and exports `./client` → `src/client.tsx` (plugin) plus `./approval.js` → `src/approval.tsx` (window component). The dedicated `approval.html` entry (`apps/web/src/entries/approval.tsx`) applies the theme and boots `@lucky/ui-theme/client` with this plugin at `windowName = 'approval'`; the plugin mounts `ApprovalWindow` only in that document.

At runtime the desktop shell opens the window with `shell.approval.open(token)` and binds the request token through `shell.approval.bind()` / the `approval:bind` shell event. Request payloads follow `ApprovalRequestSchema` in `@lucky/contracts/approval-config.js` and arrive over the `lucky:approval` BroadcastChannel via `onApprovalRequest`; verdicts are sent with `approvalReply(token, { behavior, option })`, then `shell.approval.close()`. Content sizing goes through `shell.approval.resize(w, h)`. `APPROVAL_DEFAULTS` sets a 460×540 minimum frameless window with `modal-panel` always-on-top. There is no user configuration.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.tsx` lazily imports `ApprovalWindow` together with `@lucky/ui-window/style-console.css`; `apply(ctx)` returns unless `ctx.windowName === 'approval'`, then mounts the component inside `Suspense` through `mountWindow` from `@lucky/ui-window` as a fiber effect.

`src/approval.tsx` drives the decision flow. On bind it subscribes to `onApprovalRequest` and validates each payload with `ApprovalRequestSchema.safeParse` (invalid payloads are logged and dropped). Escape and the window close button deny; there is no Enter-to-approve shortcut. `decide()` is guarded by a `settled` ref, adds the `is-closing` exit class, waits 170 ms, sends the reply, then calls `shell.approval.close()`: Deny sends `{ behavior: 'deny', option: 'rejected' }`, Allow once sends `{ behavior: 'allow', option: 'allowed-once' }`, and Allow always sends `{ behavior: 'allow', option: 'allowed-always' }`. The `approval:cancel` shell event also denies, and `is-closing` is removed on the next request in a layout effect.

Arguments render through `ArgsView` / `ArgRow`: multiline or long strings become a clamped `CodeBlock` (10 lines or 700 characters, with a show-all toggle), string arrays render as chips truncated after 16 entries, booleans as a switch, objects recurse to depth 2 and then fall back to JSON, and arguments are hidden when a diff is present. `src/approval-diff.tsx` is a lazy chunk that renders the file row, `+`/`−` counts, and a side-by-side deferred `DiffCard` from `@lucky/ui-settings-sessions/sessions/diff-viewer.js` fed by `parseDiff` from `@lucky/ui-components/diff.js`. Fit measures once per request: width is the widest `.d2h-code-side-line` × 2 + 180 clamped to 460, 90% of `screen.availWidth`, and 1440 px; height is titlebar + scroll body + footer + 28 px; non-diff requests fit on the next animation frame, while diff requests wait for `DiffCard`'s `onReady` and then refit. `src/locales.ts` registers the `approval` namespace with `zh` and `en` messages.

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Plugin entry: Approval document detection and window mount |
| [`src/approval.tsx`](src/approval.tsx) | Request binding, argument rendering, verdict flow, and auto-fit |
| [`src/approval-diff.tsx`](src/approval-diff.tsx) | Lazy diff preview chunk |
| [`src/locales.ts`](src/locales.ts) | `approval` locale namespace |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [contracts package](../contracts/README.md) — `ApprovalRequestSchema`, `ApprovalReplySchema`, and `APPROVAL_DEFAULTS`.
- [ui-window-ask package](../ui-window-ask/README.md) — the sibling question interrupt window.
- [ui-window package](../ui-window/README.md) — `WindowShell`, `mountWindow`, and the console stylesheet.
- [ui-settings-sessions package](../ui-settings-sessions/README.md) — the `DiffCard` viewer used for diff previews.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no model context.

#### KV Cache effect

None; the window renders tool-call approval prompts and never touches model requests or prompt text.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the Approval window needs special care. They are current constraints, not a task backlog.

- Without the desktop shell (`shell.approval.bind()` unavailable) the window binds no token and stays on its waiting placeholder.
- Layout is fitted once per request plus one refit when a deferred diff paints; the window starts at the 460×540 minimum and clamps width to 90% of the available screen up to 1440 px, so wider diffs scroll instead of widening further.
- The verdict set is fixed to deny, allow once, and Lucky's rule-persisting allow always (dsh has no allow-always outcome of its own); closing the window or pressing Escape always counts as deny.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
