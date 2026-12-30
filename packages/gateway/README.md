---
description: "The gateway domain map: the engine-neutral messaging gateway engine that binds platform adapters to an agent through GatewayHostPort."
kind: "package-group"
---

# gateway/ — messaging gateway family

English | [中文](README.zh.md)

## Summary

The gateway family turns configured messaging bot instances into agent sessions. `gateway/` owns the engine-neutral gateway engine: platform adapters, inbound dispatch, outbound delivery, media, the park mechanics every agent integration relays, session-reset clocks and per-chat voice modes, bound to an agent only through `GatewayHostPort`. The engine imports no agent runtime; the dsh adapter is [`plugins/lucky-gateway`](../../plugins/lucky-gateway/README.md) (`@lucky/dsh-gateway`), which supplies the dsh ports and publishes the engine as the `gateway` ctx service. The engine itself registers no ctx service.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`gateway/`](gateway/README.md) | Messaging gateway engine: platform adapters, inbound/outbound paths, media, parks, session reset and voice modes | — (`plugins/lucky-gateway` publishes the `gateway` ctx service) |

-----

<a id="related-documentation"></a>
## Related documentation

- [@lucky/gateway](gateway/README.md) — the engine and its host port.
- [`plugins/lucky-gateway`](../../plugins/lucky-gateway/README.md) — the dsh adapter that publishes `ctx.gateway`.
- [@lucky/agent-contract](../agent/contract/README.md) — `AgentGatewayService`, the contract the engine satisfies.
- [settings/schemas.ts](../settings/settings/src/schemas.ts) — the `gateway` configuration shape the panel reads.
- [api/server/src/routes/org/gateway.ts](../api/server/src/routes/org/gateway.ts) — inbound webhook routes.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Keep the engine engine-neutral: every agent capability (creating a session, driving a turn, reading activity, resolving credentials, speaking a reply, transcribing a PCM clip) arrives through `GatewayHostPort` callbacks implemented by the dsh adapter. Platform adapter code belongs under `gateway/src/` beside the engine; a new agent integration is a new adapter package, not a branch here.

</details>
