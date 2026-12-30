---
description: "The dsh adapter for @lucky/gateway — binds the engine-neutral messaging gateway to the lucky backend's turns, session log, credentials and dsh's approval/user-question waterfalls, and publishes the `gateway` ctx service the console reads."
kind: "package-reference"
---

# @lucky/dsh-gateway

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-gateway` is the dsh side of lucky's messaging gateway. The engine — platform adapters, inbound dispatch, delivery, streaming, media, the park mechanics, the session-reset clock and the voice modes — lives in [`@lucky/gateway`](../../packages/gateway/gateway/README.md) and imports no agent engine. This plugin supplies the dsh half: the `GatewayHostPort` that drives turns through the backend's `agentBridge` (the same seam the chat route uses), reads the bound session's last event through `ctx.sessionQuery`, resolves and stores credentials through `ctx.credentials`, and the prepended listeners that carry dsh's `approval/request` and `user-questions/request` waterfalls into the chat a gateway turn came from. It publishes the engine as the `gateway` ctx service the backend API routes read, and boots the engine when `~/.lucky/gateway.json` exists.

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

The bundle patch declares the row (`lucky-gateway` → `@lucky/dsh-gateway`); this package binds the engine it mounts. `apply()` publishes the `gateway` service immediately and, once the credential provider is composed (`ctx.inject(['credentials'])`) and `~/.lucky/gateway.json` exists, boots the engine: every enabled instance connects in the background, so a slow or broken platform delays nothing else. Disposal returns the engine shutdown promise, so Cordis and HMR wait for every adapter to close before the row is replaced and an in-flight connect is discarded rather than published.

### The dsh ports

| Port | dsh source |
|---|---|
| `createSession()` | `agentBridge.createSession` — dsh's session controller mints the id the instance binds |
| `turn(sessionId, text, opts)` | `agentBridge.turn` — drives `invoke`, the chat route's own turn seam; permissions stay the session's dsh preset and `chat: false` keeps it off lucky's window surface |
| `lastActivity(sessionId)` | `ctx.sessionQuery.readSession(SessionId(...))` — the log's last event time, else its `createdAt`; null (with a log line) when the query engine is absent or the log unreadable |
| `resolveCredential(ref)` / `describeCredential(ref)` | `ctx.credentials.resolve` / `.describe` |
| `setCredential(ref, value)` | `setStoredCredential` (`@lucky/dsh-core/credentials.js`) — the same durable write the console route uses |

The bridge is resolved per message: this plugin applies before the backend registers it.

### The park relay

`parks.ts` registers two answerers **prepended** on dsh's `approval/request` and `user-questions/request` waterfalls, because dsh's api-remotes forwarder is composed ahead of every bundle plugin and would otherwise claim a chat-only park for a window nobody is looking at. The prompt rendering, the reply grammar, the one-park-per-instance hold and its deadline are the engine's; this file adds the dsh rule layer (`matchPermissionPattern` / `rememberApproval`, the same matcher and rule store the window's own verdict uses) and delegates on every path it cannot deliver. A gateway-owned turn whose transport is down is rejected rather than delegated — nobody is looking at the dsh card either.

### What the service exposes

The `gateway` ctx service is the contract's `AgentGatewayService`: `status`, `logs`, `config`, `updateConfig`, `reconnect`, `setSessionBinding`, `credentialRef`, `credentialValue`, `setCredential`, `send`, `resetSession`, `handleWebhook`, `handleFeishu`, `turnTargetOf`, `voiceTargetOf`, `voiceModeOf`, `setVoiceMode`, `voiceChannelJoin`, `voiceChannelLeave` and `voiceChannelInfo`. It is reachable only after the dsh host booted; the provider RPC namespace `gateway.*` and the inbound HTTP routes (`/hooks/webhook/*`, `/hooks/feishu/webhook`) delegate to it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

- **The engine is engine-neutral; this package is the seam.** Nothing under `packages/gateway/gateway` imports `@deepseek-ai/*`. Everything dsh-shaped — the ctx service, the waterfalls, the credential writes, the session log read — lives here, so another agent integration can bind the same engine without touching it.
- **One engine per process.** The engine's adapter registry, metrics and timers are module state; `createGateway(host)` replaces the port on every (re)boot and returns the service face, so a host restart rebuilds the dsh binding while the engine's state carries over exactly as before.
- **The snapshot is the engine's.** `status` and `logs` read the engine's own maps and ring; the plugin keeps no copy.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `name` / `Config` / `apply`; the dsh `GatewayHostPort`; the `gateway` service delegation; the boot gate and disposal |
| [`src/parks.ts`](src/parks.ts) | The two prepended dsh waterfall answerers over the engine's park mechanics |

The engine and its full source map are documented in [`@lucky/gateway`](../../packages/gateway/gateway/README.md).
</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`packages/gateway/gateway/README.md`](../../packages/gateway/gateway/README.md) — the engine, its host port, the config and the platform adapters.
- [`packages/dsh/core/src/gateway-bridge.ts`](../../packages/dsh/core/src/gateway-bridge.ts) — `agentBridge`: the session creation and turn driver this adapter's ports call.
- [`packages/api/server/src/routes/org/gateway.ts`](../../packages/api/server/src/routes/org/gateway.ts) — the inbound webhook/Feishu mounts that delegate to the service; the console `gateway.*` RPC handlers live in [`packages/api/server/src/rpc/org.ts`](../../packages/api/server/src/rpc/org.ts).
- [`packages/permissions/permissions/src/match.ts`](../../packages/permissions/permissions/src/match.ts) — `matchPermissionPattern` / `rememberApproval`, which the relay consults before asking a human.

-----

<a id="model-experience"></a>
## Model Experience

None from this package — the adapter contributes no prompt section and registers no tool. The model sees the gateway conversation the same way it sees any turn: the inbound text and its attachment blocks, with the agent's own park verdicts. The engine's README documents the media and park model in full.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits are the engine's; the adapter adds one of its own.

- **The bridge must exist when a message arrives** — a message that reaches an instance before the backend provides `agentBridge` fails its turn (`agent bridge unavailable`); the plugin applies before the bridge is registered, so the port resolves it per message rather than caching it.
- **A host reboot disposes the service** — the old `gateway` service belongs to the disposed tree; the next tree republishes it and re-runs the boot gate. Requests that arrive during the gap see the host not ready.
- **Everything the engine documents** — per-instance (not per-chat) conversations, one park in flight per instance, silent automatic reconnects, platform-dependent streaming, opt-in sender admission and Discord-only outbound voice. See [`@lucky/gateway`'s limitations](../../packages/gateway/gateway/README.md#known-limitations-and-deferred-work).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The park answerers must stay prepended, and each must call `next()` on every path where it cannot deliver — anything else quietly steals parks from sessions it does not own. The `gateway` service name is the only handle the backend has; the engine name (`@lucky/gateway`) and the plugin name (`@lucky/dsh-gateway`) are separate packages and neither re-exports the other's plugin row. The engine's module state is process-global and boot-scoped, so a restart of the dsh host re-binds the port and re-runs `initGateway` without recreating the state.
</details>
