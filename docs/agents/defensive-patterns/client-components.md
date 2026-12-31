# Client component defensive patterns

- **Projection before rendering.** Keep chat/bubble logic in pure functions (`deriveBubbleStack`, `overlayReducer`) with unit tests; components render props only.
- **Absent ≠ dead.** Any list pushed over BroadcastChannel/IPC must distinguish "not in this push" (temporarily hidden by a queue/cap/superseding row) from "destroyed" (finished exit). Marking absence as destruction kills bubbles that return later — mark `dead` only on the explicit `drop` after exit.
- **Caps apply to intermediate rows only.** `CHAT_LIMITS.maxVisible` / `maxToolBubbles` cap Think and tool rows; prose is never evicted by a count, and the sounding prose bubble is moved to the primary (last) stack slot — never displace the item the voice is on.
- **Stable keys and identity.** React keys are bubble/message ids. Reducer transitions that replace a placeholder must preserve its id (`commitThinking` keeps the trailing empty prose message) so projections keyed by id keep working.
- **Field-level equality for streamed payloads.** Structured clone mints new objects; memo comparisons (`sameBubbleMessage`) compare the fields actually painted, and `BubbleSync` skips posting when nothing visible changed.
- **CSS modules do not match literal class names.** A TSX `className="ui-foo"` needs `:global(.ui-foo)` in the module (or `makeScoped(css)` `m('foo')`). State modifiers on hashed classes (`is-updating` appended as plain string) are not mapped — put dynamic modifiers through the helper or `data-*` attributes.
- **`transparent` text fill inherits.** `-webkit-text-fill-color: transparent` / `background-clip: text` leaks into every descendant, so the sweep span must wrap text nodes only — never an element with its own background (an inline-code chip would turn into a solid block).
- **TTS sweep wraps rendered text nodes.** Markdown output is React-managed, and `wrapSounding` splits text nodes under it; the MarkdownText instance is therefore remounted (keyed on prefix and sounding text) whenever the sweep range changes. Never let React reconcile over wrapped nodes.
- **Effects own their subscriptions and rAFs.** Every `bus.on`, `channel.onmessage`, timer, and `requestAnimationFrame` is registered in an effect with a cleanup; idle-close timers use the same effect.
- **Overlay windows are display-only.** Chat state lives in the pet; the overlay receives plain serializable stacks. Do not add a second store in the overlay.
- **Reduced motion restates resting state.** When cancelling animations, re-apply the final opacity/transform the animation carried.
- **Accessible names on icon-only controls** (`aria-label` + `title`); loading/disabled states set `disabled`/`aria-busy` and never swap to a generic glyph unless it is the design.
