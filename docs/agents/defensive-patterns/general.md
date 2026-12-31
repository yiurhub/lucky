# General defensive patterns

- **Validate at the boundary, trust inside.** Parse config, files, wire/JSON, model/tool input, and IPC arguments; then use typed values. Do not add runtime guards for values TypeScript already guarantees in-process.
- **Fail loud at boot, soft in the background.** Required services fail the process (the `agent` phase exits); optional phases log and report via health facts rather than leaving half-initialized state.
- **No silent fallbacks.** A missing referent is an error or a hidden surface, not a stale default. No dual-read of old and new formats.
- **Own your cleanup.** Every timer, listener, subscription, subprocess, and window created has a disposer attached to the fiber/effect/component that owns it. Async continuations check cancellation generation before mutating state (e.g. the TTS `speechTurnRef` guard: a stale `whenIdle` continuation must not clear a newer turn).
- **Ordered state machines for window/IPC visibility.** Main-process show/hide decisions are idempotent and tolerate out-of-order IPC (`bubble:show` / `bubble:empty`); never assume message arrival order between different renderer processes.
- **One owner per fact.** A stored value has one writer and one reader path; if two places compute it, extract the owner.
- **Ids are opaque.** Session ids, message ids, tool call ids, and bubble ids are compared, never parsed or assumed unique across lifetimes (`randomUUID` from `@deepseek-ai/dsh-util-crypto`).
- **Bounded collections.** Maps/sets that grow per turn or per frame (speech meta, dead ids, retiring timers, notices) have a cap or are cleared on teardown/round end.
- **Errors carry actionable text.** Localized user-facing messages use the error copy tables; log records carry scope + fields. Never log credentials or tokens.
- **Report honestly.** State which checks ran, what they printed, and what was not verified (packaged install, real audio, real provider).
