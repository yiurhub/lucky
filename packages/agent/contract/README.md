---
description: "The engine-neutral agent contract: the service tree lucky's backend consumes and the provider protocol an agent adapter implements."
kind: "package-reference"
---

# @lucky/agent-contract

English | [中文](README.zh.md)

## Summary

`@lucky/agent-contract` is the boundary between lucky and whichever agent engine it runs on. It declares — as structural types, with no engine imports — the service tree lucky's modules read (`sessions`, `sessionController`, `sessionProjections`, `agents`, `workspaceRegistry`, `llm`, `tools`, `commands`, `fs`, `mcp`, …), the tree events they subscribe to, and the provider lifecycle an adapter implements. The console-facing seams an adapter also publishes — `mcp`, `skillStore`, `toolCatalog`, `providers`, `permissions`, `gateway` — are optional members of the same tree: an engine without one simply hides that console surface. dsh is the default adapter; another agent project is a package that implements the same contract.

## Use this package

```ts
import type { AgentContext, AgentRuntimeProvider, AgentTurnsService } from '@lucky/agent-contract'

export function createProvider(): AgentRuntimeProvider {
  return {
    id: 'my-engine',
    async start(options) { /* boot; run options.bootHook(ctx) after */ },
    stop: async () => {},
    restart: async () => {},
    info: () => ({ id: 'my-engine', version, generation, ready, port, authUrl }),
    context: () => liveTree ?? undefined,
    turns: () => liveTurns ?? undefined,
  }
}
```

An adapter package is selected by `config.json`'s `agent.runtime`: the built-in id `dsh` maps to `@lucky/dsh-core/runtime-provider.js`; any other value is imported as a package name. Installing the package and editing that field adapts lucky to a new engine without touching lucky's source.

The optional `updates` member of `AgentRuntimeProvider` is the agent-generic update provider: an adapter implements `AgentUpdateProvider` (`info` / `check` / `prepare` / `apply`) for its own implementation layer, and lucky's desktop auto-update consumes it through `getAgentUpdateProvider()`. An engine without an update source simply omits `updates`.

Required services are listed in `REQUIRED_SERVICES`; `assertAgentContext` fails the boot loud when an adapter omits one, so a missing capability never surfaces as a mystery `null` in a route.

## Understand the implementation

The contract is deliberately structural. `AgentContext.on` has typed overloads for the events lucky uses (`session/event`, `session/created`, `session/disposed`, `connection/request`, `settings/document-updated`); every other event falls through to an untyped overload. `AgentTurnsService` is the one turn entry: `invoke` returns a reply string or an async frame stream, and `ensure` / `resolvePark` / `isChatDriven` / `dispose` cover the session's live agent.

## Known limitations

- The contract describes only the capabilities lucky consumes today; a new lucky feature that reaches a new engine capability adds a method here and to every adapter.
- Stream frames are `unknown` at the contract boundary — the wire vocabulary is lucky's own (`@lucky/agent/wire.js`), decoded by the caller.
