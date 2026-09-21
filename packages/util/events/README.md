---
description: "lucky's typed process-wide event bus: the named events the backend, the plugins and the client-facing WebSocket bridge use to announce state changes."
kind: "package-reference"
---

# @lucky/events

English | [中文](README.zh.md)

## Summary

`@lucky/events` is the one bus every lucky module announces state changes on and the WebSocket bridge subscribes to. It is a Node `EventEmitter` with two additions: an `onAny` subscription that sees every event, and a fixed `EVENTS` map so an event name has one spelling. Import `dispatch` to fire and `bus` to listen; the payload shapes for the events that have one are documented next to their name. It carries no domain logic and stores nothing — a subscriber that misses an event has missed it, and the interesting content of an event (a session's messages, a tool's output) always lives in the store the event points at.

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

```ts
import { dispatch, EVENTS, bus } from '@lucky/events';

dispatch(EVENTS.CONFIG_CHANGED);                       // producer: name from the map, never a literal

const off = bus.on(EVENTS.AGENT_DONE, (payload) => { /* … */ });
const offAny = bus.onAny((event, payload) => console.log(event));  // every event, one subscriber
off(); offAny();
```

### When to choose it

Use it when something must happen in another part of the process as a consequence of a change here — a settings toggle the renderer must refetch, a background task that finished, an approval that parked. Do not use it as a request/response channel or as a work queue: there is no reply, no retry and no ordering guarantee beyond "listeners run after the emitter returns from `super.emit`". A signal that crosses a process boundary belongs in the HTTP API instead.

### What @lucky/events gives you

- **`EVENTS`** — the named events, each documented with its payload inline in the source.
- **`dispatch(event, payload?)`** — the single emit entry point.
- **`bus`** — the shared emitter; `on`/`once`/`off` from `EventEmitter` plus `onAny(fn)` (returns an unsubscribe function) and `offAny(fn)`.
- **`EventName`** and **`CompactionDonePayload`** — the event-name union, and the one payload type that is modelled.

### The events

| Constant | Name | Meaning |
|---|---|---|
| `CRON_TRIGGERED` | `cron:triggered` | A cron job fired and its turn is starting |
| `SKILL_SUGGEST` | `skill:suggest` | A cron run produced a skill suggestion |
| `BG_TASK_DONE` | `bg:task:done` | A background bash task settled |
| `BG_TASK_OUTPUT` | `bg:task:output` | A streaming chunk from a background bash task |
| `AGENT_DONE` | `agent:done` | A background agent run settled |
| `AGENT_PROGRESS` | `agent:progress` | A background agent's periodic progress summary |
| `APPROVAL_PENDING` | `approval:pending` | A turn parked on approval with no live chat stream |
| `APPROVAL_SETTLED` | `approval:settled` | A parked approval or ask was settled from any channel |
| `SKILL_INSTALL_PROGRESS` | `skill:install:progress` | Skill install progress |
| `COMPACTION_DONE` | `compaction:done` | A compaction pass rewrote the checkpoint |
| `TOOL_ENABLED_CHANGED` | `tool:enabled-changed` | A tool's enabled state was toggled |
| `SKILL_ENABLED_CHANGED` | `skill:enabled-changed` | A skill's enabled state was toggled |
| `MCP_ENABLED_CHANGED` | `mcp:enabled-changed` | An MCP server's enabled state was toggled |
| `SESSION_META_CHANGED` | `session:meta-changed` | A session's model/effort binding changed |
| `SESSION_ADDED` | `session:added` | A session joined the list (no sessionId in the payload) |
| `SESSION_REMOVED` | `session:removed` | A session left the list (no sessionId in the payload) |
| `CONFIG_CHANGED` | `config:changed` | `config.json` changed on disk |
| `PERSONAS_CHANGED` | `personas:changed` | A persona on disk was added, edited or removed |
| `USAGE_RECORDED` | `usage:recorded` | A usage-log row was written |
| `PERMISSION_MODE_CHANGED` | `permission:mode-changed` | The dsh permission default preset changed |

### Observable success and failures

`dispatch` returns nothing and always succeeds — an event with no listener is simply dropped. A listener that throws inside `onAny` is swallowed so the remaining `onAny` listeners still run; a named listener that throws propagates out of `emit`, so a producer can be broken by a careless subscriber. The two session lifecycle events deliberately carry no session id: the WebSocket bridge filters events per client by session, and every list consumer must re-read regardless.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

Two decisions, both about reachability. First, **one bus instance across everything**, including a plugin's copy of the module — the bus is kept on a `Symbol.for('lucky.eventBus')` global, the same cross-build trick the dsh host uses, because a plugin loaded into the dsh tree may resolve its own copy of this package and an event fired there must still reach the src-side subscribers. Second, **`onAny` after named listeners**: `emit` calls `super.emit` first and only then fans out to the wildcard subscribers, so a named handler sees the event before any observer does.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The `BusWithAny` emitter, the shared-instance bridge, `EVENTS`, `EventName`, `CompactionDonePayload` and `dispatch` |
| — | No runtime invariant companion is published; the bus is a plain in-process emitter with no persisted state to cross-check. |

### Emission order and the global instance

`emit` returns whatever the named listeners returned, then walks the `onAny` set in insertion order with each call wrapped so one failure cannot stop the rest. `sharedBus` lazily creates the instance on the global symbol and reuses whatever is already there, so two copies of the module in one process observe one bus; `setMaxListeners(50)` covers a window that subscribes from many places.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [util/ family](../README.md) — the three library packages in this domain.
- [Util core package](../core/README.md) — the other cross-cutting helper set, including the logger these events are usually logged through.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. The bus carries no model-facing content; the events that concern a conversation reach the model through the systems that act on them.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the bus is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **Payloads are untyped** — only `compaction:done` has a declared type; every other event's payload is `unknown` at the listener, and its shape is documented in a comment. A producer and a consumer can drift without any compile error.
- **Nothing is stored or replayed** — no history, no late-subscriber catch-up, no persistence across a restart; a subscriber that attaches after an event has missed it for good.
- **Delivery is synchronous and unordered across producers** — listener order is subscription order, and a slow listener delays the producer's own call; there is no queue or backpressure.
- **A throwing named listener propagates** — only `onAny` failures are contained, so a careless `bus.on` subscriber can break the producer that emitted.
- **The bus is exported raw** — `bus.emit` is public, so a producer can bypass `dispatch` and its name lookup; keeping every name in `EVENTS` is a convention, not an enforced rule.
- **Every subscriber owns its unsubscribe** — the module keeps no registry, so a listener that outlives its component leaks for the process lifetime.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The `Symbol.for` instance is the load-bearing part: lucky boots this module from source under tsx while the dsh plugins import the built copy, and without the global, plugin-fired events (cron results, skill suggestions) would be invisible to the src-side WebSocket bridge in development only — the kind of bug that ships. When adding an event, give the constant a payload comment next to it; that comment is the only contract a listener has.

</details>
