---
description: "Selects the configured agent engine adapter and exposes its service tree and turn surface through the agent contract."
kind: "package-reference"
---

# @lucky/agent-runtime

English | [中文](README.zh.md)

## Summary

`@lucky/agent-runtime` is how lucky's backend reaches the agent engine. It resolves the adapter from `config.json`'s `agent.runtime` (default `dsh`), starts it with lucky's boot hook, keeps the provider on a `Symbol.for` global so every module instance agrees, and hands the rest of the tree one accessor pair: `getAgentContext()` for the services and `getAgentTurns()` for the turn surface.

## Use this package

```ts
import { getAgentContext, getAgentTurns, isAgentRuntimeReady } from '@lucky/agent-runtime'

if (isAgentRuntimeReady()) {
  const ctx = await getAgentContext()
  const sessions = await ctx.sessionPersistence.list()
  const reply = await (await getAgentTurns()).invoke('hello', { sessionId })
}
```

`startAgentRuntime({ bootHook })` is called once by the boot phase. The hook runs after every boot, including a supervisor restart.

## Understand the implementation

The provider protocol comes from `@lucky/agent-contract`. `context()` is published before the provider returns from `start()`, so the boot hook can read the tree it was handed — `getAgentContext()` therefore returns a published tree without waiting, and only awaits `start()` when the tree is not up yet. `assertAgentContext` runs after start: an adapter missing a required service fails the boot loud.

### Choosing an engine

| `agent.runtime` | Provider |
|---|---|
| `dsh` (default) | `@lucky/dsh-core/runtime-provider.js` (lucky's dsh adapter) |
| any other string | the package of that name, which must export `createProvider()` |

The adapter owns engine lifecycle, the service-tree mapping and the turn surface; lucky's modules never import an engine directly. An adapter that can update its own implementation layer also exposes `updates`; `getAgentUpdateProvider()` returns that provider, and the desktop update coordinator checks it alongside the desktop release.

## Known limitations

- One runtime per process: starting twice returns the first provider.
- The provider is resolved at start; changing `agent.runtime` needs a process restart.
