# Defensive patterns

Failure-mode checklists by surface. Read the owning file before changing a package surface, a remote method, a client component/state path, or the bubble/TTS pipeline.

| File | Covers |
|---|---|
| [general.md](general.md) | Boundaries, async, resources, failure reporting |
| [client-components.md](client-components.md) | React components, subscriptions, effects, overlay/BroadcastChannel, CSS modules |
| [conversation-and-session.md](conversation-and-session.md) | Chat store, bubble projection, overlay reducer, TTS queue, streaming frames, session switching |

Each pattern states the failure it prevents; a fix without its test is incomplete.
