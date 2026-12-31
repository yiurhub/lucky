---
description: "The engine-neutral agent contract: the service tree lucky's backend consumes and the provider protocol an agent adapter implements."
kind: "package-reference"
---

# @lucky/agent-contract

English | [中文](README.zh.md)

## Summary

`@lucky/agent-contract` is the boundary between lucky and whichever agent engine it runs on. It declares — as structural types, with no engine imports — the service tree lucky's modules read (`sessions`, `sessionController`, `sessionProjections`, `agents`, `workspaceRegistry`, `llm`, `tools`, `commands`, `fs`, `mcp`, …), the tree events they subscribe to, and the provider lifecycle an adapter implements. The console-facing seams an adapter also publishes — `mcp`, `skillStore`, `toolCatalog`, `providers`, `permissions`, `gateway` — are optional members of the same tree: an engine without one simply hides that console surface. dsh is the default adapter; another agent project is a package that implements the same contract. The skill store seam reports each installed row's recorded upstream origin (`AgentSkillOrigin`) and accepts an optional in-place `update`; its Remote namespace adds `checkUpdates` and `updateSkill` beside the catalog methods. The package also declares the host **Remote contract** in `remote.js` — the client-callable namespace/method table over the provider-layer RPC (`POST /api/<namespace>/<method>`), built on dsh's Typert protocol so the provider server and the client Remote stack read one declaration.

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

Required services are listed in `REQUIRED_SERVICES`; `assertAgentContext` fails the boot loud when an adapter omits one, so a missing capability never surfaces as a mystery `null` in a handler.

### Remote contract

```ts
import {
  REMOTE_NAMESPACES,
  bindRemoteService,
  createRemoteHostContribution,
  createRemoteInfo,
  remoteDescriptors,
} from '@lucky/agent-contract/remote.js'
```

`REMOTE_NAMESPACES` lists every lucky-hosted namespace with its Cordis service key and methods: base (`skillStore`, `mcp`, `toolCatalog`, `providers`, `config`, `registry`, `usage`), core (`plugins`, `pluginManager`, `pluginInventory`, `pluginRegistryProbe`, `theme`, `model`, `dsh`, `agentUpdate`, `tray`), media (`live2d`, `tts` including `synthesize`, `references`), org (`personas`, `permissions`, `memory`, `gateway`) and session (`sessions`, `agents`, `chat` — `send`, `attach`, `cancel`). `createRemoteInfo()` turns that table into the Typert `TypertRemoteInfo` (input as a strict `z.record(string, unknown)` codec, result `unknown`, direct invocation) the client mounts; `createRemoteHostContribution()` / `remoteDescriptors()` publish the same descriptors to the host's `ctx.typert` registry; `bindRemoteService(service, serviceKey, namespace?)` binds a live service instance as a Remote namespace receiver.

## Remote transport layering

Lucky is the provider layer and the agent engine (dsh by default) is the implementation layer behind this contract. The client never talks to the engine: the client Remote stack speaks the Typert method RPC to the provider server's `POST /api/<namespace>/<method>`, and the server's `rpc/` handlers resolve the contract services (or lucky's own packages) and return the method result. There is no OpenAPI/REST resource layer in between; the remaining `/ws` WebSocket and HTTP routes carry only pushed events, static/media bytes, webhooks and health.

## Understand the implementation

The contract is deliberately structural. `AgentContext.on` has typed overloads for the events lucky uses (`session/event`, `session/created`, `session/disposed`, `connection/request`, `settings/document-updated`); every other event falls through to an untyped overload. `AgentTurnsService` is the one turn entry: `invoke` returns a reply string or an async frame stream, and `ensure` / `resolvePark` / `isChatDriven` / `dispose` cover the session's live agent.

The Remote declaration module is split by area — `remote-core.ts`, `remote-media.ts`, `remote-org.ts`, `remote-session.ts` — and `remote.ts` concatenates `REMOTE_NAMESPACES` and wraps dsh's `createTypertRemoteInfo` / `bindTypertRemote`. The package depends on `@deepseek-ai/dsh-typert-protocol` and `zod` for that codec vocabulary; the rest of the contract remains type-only.

## Known limitations

- The contract describes only the capabilities lucky consumes today; a new lucky feature that reaches a new engine capability adds a method here and to every adapter.
- Stream frames are `unknown` at the contract boundary — the wire vocabulary is lucky's own (`@lucky/agent/wire.js`), decoded by the caller.
- Remote methods are unary: input is an untyped record and the result is `unknown`; streamed/watched invocations are not declared yet (the client Remote stack's `openStream` throws `remote streams are not enabled`; chat streaming rides `chat.*` RPC plus `/ws` push frames instead).
- The Remote namespaces are the provider-layer surface only; the agent engine's native services are not exposed as Remote namespaces.
